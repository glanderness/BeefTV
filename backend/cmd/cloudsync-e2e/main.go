package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/gorm"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	sub := os.Args[1]
	args := os.Args[2:]

	var err error
	switch sub {
	case "status":
		err = cmdStatus(args)
	case "seed-canvas":
		err = cmdSeedCanvas(args)
	case "edit-node":
		err = cmdEditNode(args)
	case "push":
		err = cmdPush(args)
	case "pull":
		err = cmdPull(args)
	case "revisions":
		err = cmdRevisions(args)
	case "restore":
		err = cmdRestore(args)
	case "verify":
		err = cmdVerify(args)
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: cloudsync-e2e <status|seed-canvas|edit-node|push|pull|revisions|restore|verify> [flags]")
}

type commonFlags struct {
	dataDir   string
	serverURL string
	apiKey    string
	device    string
	canvasID  string
	userID    string
}

func bindCommonFlags(fs *flag.FlagSet) *commonFlags {
	cf := &commonFlags{}
	fs.StringVar(&cf.dataDir, "data-dir", "", "local workspace data directory (required)")
	fs.StringVar(&cf.serverURL, "server-url", "", "remote BeefTV server origin (e.g. https://beeftv.cn)")
	fs.StringVar(&cf.apiKey, "api-key", "", "BeefTV Bearer API key")
	fs.StringVar(&cf.device, "device", "", "device label")
	fs.StringVar(&cf.canvasID, "canvas-id", "", "canvas ID")
	fs.StringVar(&cf.userID, "user-id", "", "local workspace user ID (defaults to workspace owner)")
	return cf
}

func openWorkspace(cf *commonFlags) (*gorm.DB, *asset.FileStore, *cloudsync.Service, string, func(), error) {
	if strings.TrimSpace(cf.dataDir) == "" {
		return nil, nil, nil, "", nil, errors.New("--data-dir is required")
	}
	db, err := database.Open(database.Config{DataDir: cf.dataDir})
	if err != nil {
		return nil, nil, nil, "", nil, err
	}
	cleanup := func() {
		if sqlDB, sqlErr := db.DB(); sqlErr == nil {
			_ = sqlDB.Close()
		}
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		cleanup()
		return nil, nil, nil, "", nil, err
	}
	userID := strings.TrimSpace(cf.userID)
	if userID == "" {
		var ws model.Workspace
		if err := db.Order("created_at ASC").First(&ws).Error; err == nil && ws.ID != "" {
			userID = ws.ID
		} else {
			userID = "local-owner"
		}
	}
	fs := asset.NewFileStore(cf.dataDir)
	creds := cloudsync.StaticCredentialProvider{
		Origin:      cf.serverURL,
		APIKey:      cf.apiKey,
		AccountName: cf.device,
	}
	svc := cloudsync.NewService(db, fs, canvas.New(repository.New(db), nil), creds, cf.device)
	svc.SetTempDir(cloudsync.DefaultTempDir(cf.dataDir))
	return db, fs, svc, userID, cleanup, nil
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func cmdStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	_ = fs.Parse(args)
	_, _, svc, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()
	status, err := svc.Status(context.Background(), userID)
	if err != nil {
		return err
	}
	canvases, err := svc.ListCanvases(context.Background(), userID)
	if err != nil {
		return err
	}
	return printJSON(map[string]any{"status": status, "canvases": canvases})
}

func cmdSeedCanvas(args []string) error {
	fs := flag.NewFlagSet("seed-canvas", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	title := fs.String("title", "云同步测试画布", "canvas title")
	nodeID := fs.String("node-id", "node-1", "initial node ID")
	nodeTitle := fs.String("node-title", "开场镜头", "initial node title")
	content := fs.String("content", "初始文本内容", "initial node content")
	mediaFile := fs.String("media-file", "", "optional local media file to attach as a Resource")
	mediaID := fs.String("media-id", "", "optional fixed resource ID for attached media")
	mediaMime := fs.String("media-mime", "image/png", "MIME type for attached media")
	_ = fs.Parse(args)

	if strings.TrimSpace(cf.canvasID) == "" {
		return errors.New("--canvas-id is required")
	}
	db, fileStore, _, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()

	now := time.Now().UTC()
	nodes := []map[string]any{
		{
			"id":       *nodeID,
			"type":     "text",
			"title":    *nodeTitle,
			"position": map[string]any{"x": 100, "y": 100},
			"width":    320,
			"height":   180,
			"metadata": map[string]any{"content": *content},
		},
	}

	var attachedResID string
	var attachedSHA string
	if strings.TrimSpace(*mediaFile) != "" {
		f, openErr := os.Open(*mediaFile)
		if openErr != nil {
			return openErr
		}
		data, readErr := io.ReadAll(f)
		_ = f.Close()
		if readErr != nil {
			return readErr
		}
		sum := sha256.Sum256(data)
		attachedSHA = hex.EncodeToString(sum[:])
		resID := strings.TrimSpace(*mediaID)
		if resID == "" {
			resID = kernel.NewID()
		}
		attachedResID = resID
		ext := strings.ToLower(filepath.Ext(*mediaFile))
		if ext == "" {
			ext = ".bin"
		}
		objectKey := filepath.ToSlash(filepath.Join("seed", resID+ext))
		if err := fileStore.Write(objectKey, strings.NewReader(string(data))); err != nil {
			return err
		}
		res := model.Resource{
			ID:             resID,
			UserID:         userID,
			Kind:           "image",
			Status:         model.ResourceStatusReady,
			Provider:       "local",
			ObjectKey:      objectKey,
			PublicURL:      assets.FileURL(resID),
			MimeType:       *mediaMime,
			Size:           int64(len(data)),
			PlaybackStatus: model.PlaybackStatusNone,
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if err := db.Save(&res).Error; err != nil {
			return err
		}
		nodes = append(nodes, map[string]any{
			"id":       "node-media-1",
			"type":     "image",
			"title":    "参考图",
			"position": map[string]any{"x": 480, "y": 100},
			"width":    320,
			"height":   240,
			"metadata": map[string]any{
				"storageKey": "resource:" + resID,
				"url":        assets.FileURL(resID),
			},
		})
	}

	payload, _ := json.Marshal(map[string]any{
		"id":          cf.canvasID,
		"title":       *title,
		"revision":    1,
		"nodes":       nodes,
		"connections": []any{},
		"createdAt":   now,
		"updatedAt":   now,
	})
	proj := model.CanvasProject{
		ID:          cf.canvasID,
		UserID:      userID,
		Title:       *title,
		PayloadJSON: string(payload),
		Revision:    1,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := db.Save(&proj).Error; err != nil {
		return err
	}
	return printJSON(map[string]any{
		"canvasId":   proj.ID,
		"userId":     userID,
		"revision":   proj.Revision,
		"resourceId": attachedResID,
		"sha256":     attachedSHA,
	})
}

func cmdEditNode(args []string) error {
	fs := flag.NewFlagSet("edit-node", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	nodeID := fs.String("node-id", "", "node ID to edit or add (required)")
	nodeTitle := fs.String("node-title", "", "new node title")
	content := fs.String("content", "", "new node metadata.content")
	posX := fs.Float64("x", 200, "x position if adding a new node")
	posY := fs.Float64("y", 200, "y position if adding a new node")
	_ = fs.Parse(args)

	if strings.TrimSpace(cf.canvasID) == "" || strings.TrimSpace(*nodeID) == "" {
		return errors.New("--canvas-id and --node-id are required")
	}
	db, _, _, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()

	var proj model.CanvasProject
	if err := db.Where("id = ? AND user_id = ?", cf.canvasID, userID).First(&proj).Error; err != nil {
		return err
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(proj.PayloadJSON), &doc); err != nil {
		return err
	}
	nodes, _ := doc["nodes"].([]any)
	found := false
	for _, raw := range nodes {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := m["id"].(string); id == *nodeID {
			if *nodeTitle != "" {
				m["title"] = *nodeTitle
			}
			meta, _ := m["metadata"].(map[string]any)
			if meta == nil {
				meta = map[string]any{}
				m["metadata"] = meta
			}
			if *content != "" {
				meta["content"] = *content
			}
			found = true
			break
		}
	}
	if !found {
		titleVal := *nodeTitle
		if titleVal == "" {
			titleVal = *nodeID
		}
		nodes = append(nodes, map[string]any{
			"id":       *nodeID,
			"type":     "text",
			"title":    titleVal,
			"position": map[string]any{"x": *posX, "y": *posY},
			"width":    300,
			"height":   180,
			"metadata": map[string]any{"content": *content},
		})
	}
	doc["nodes"] = nodes
	proj.Revision++
	proj.UpdatedAt = time.Now().UTC()
	doc["revision"] = proj.Revision
	doc["updatedAt"] = proj.UpdatedAt
	encoded, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	proj.PayloadJSON = string(encoded)
	if err := db.Save(&proj).Error; err != nil {
		return err
	}
	return printJSON(map[string]any{
		"canvasId": proj.ID,
		"nodeId":   *nodeID,
		"added":    !found,
		"revision": proj.Revision,
	})
}

func cmdPush(args []string) error {
	fs := flag.NewFlagSet("push", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	autoResolve := fs.Bool("auto-resolve", true, "automatically 3-way merge on 409 conflict")
	summary := fs.String("summary", "", "revision summary")
	_ = fs.Parse(args)
	if strings.TrimSpace(cf.canvasID) == "" {
		return errors.New("--canvas-id is required")
	}
	_, _, svc, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()
	res, err := svc.PushCanvas(context.Background(), userID, cf.canvasID, cloudsync.PushOptions{
		AutoResolve: *autoResolve,
		Summary:     *summary,
		ActorLabel:  cf.device,
	})
	if err != nil {
		return err
	}
	return printJSON(res)
}

func cmdPull(args []string) error {
	fs := flag.NewFlagSet("pull", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	force := fs.Bool("force", false, "overwrite unsynced local edits")
	_ = fs.Parse(args)
	if strings.TrimSpace(cf.canvasID) == "" {
		return errors.New("--canvas-id is required")
	}
	_, _, svc, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()
	res, err := svc.PullCanvas(context.Background(), userID, cf.canvasID, cloudsync.PullOptions{
		ForceOverwrite: *force,
		ActorLabel:     cf.device,
	})
	if err != nil {
		return err
	}
	return printJSON(res)
}

func cmdRevisions(args []string) error {
	fs := flag.NewFlagSet("revisions", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	limit := fs.Int("limit", 20, "max revisions to fetch")
	_ = fs.Parse(args)
	if strings.TrimSpace(cf.canvasID) == "" {
		return errors.New("--canvas-id is required")
	}
	_, _, svc, _, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()
	items, err := svc.ListRevisions(context.Background(), cf.canvasID, *limit)
	if err != nil {
		return err
	}
	return printJSON(map[string]any{"items": items})
}

func cmdRestore(args []string) error {
	fs := flag.NewFlagSet("restore", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	rev := fs.Int64("rev", 0, "cloud revision number to restore")
	_ = fs.Parse(args)
	if strings.TrimSpace(cf.canvasID) == "" || *rev <= 0 {
		return errors.New("--canvas-id and positive --rev are required")
	}
	_, _, svc, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()
	res, err := svc.RestoreRevision(context.Background(), userID, cf.canvasID, *rev)
	if err != nil {
		return err
	}
	return printJSON(res)
}

func cmdVerify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	cf := bindCommonFlags(fs)
	_ = fs.Parse(args)
	if strings.TrimSpace(cf.canvasID) == "" {
		return errors.New("--canvas-id is required")
	}
	db, fileStore, _, userID, cleanup, err := openWorkspace(cf)
	if err != nil {
		return err
	}
	defer cleanup()

	var proj model.CanvasProject
	if err := db.Where("id = ? AND user_id = ?", cf.canvasID, userID).First(&proj).Error; err != nil {
		return err
	}
	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(proj.PayloadJSON), &doc); err != nil {
		return err
	}
	conflictFrames := 0
	conflictCopies := 0
	nodeByID := make(map[string]map[string]any, len(doc.Nodes))
	for _, n := range doc.Nodes {
		if id, _ := n["id"].(string); id != "" {
			nodeByID[id] = n
		}
	}
	nodeSummaries := make([]map[string]any, 0, len(doc.Nodes))
	for _, n := range doc.Nodes {
		meta, _ := n["metadata"].(map[string]any)
		isConflict, _ := meta["conflictCopy"].(bool)
		nodeType, _ := n["type"].(string)
		frameMeta, _ := meta["frame"].(map[string]any)
		frameCollapsed, _ := frameMeta["collapsed"].(bool)
		parentID, _ := n["parentId"].(string)
		hiddenByCollapsedFrame := false
		if parentID != "" {
			if parent, ok := nodeByID[parentID]; ok {
				if pMeta, ok := parent["metadata"].(map[string]any); ok {
					if pFrame, ok := pMeta["frame"].(map[string]any); ok {
						hiddenByCollapsedFrame, _ = pFrame["collapsed"].(bool)
					}
				}
			}
		}
		if isConflict && nodeType == "frame" && frameCollapsed {
			conflictFrames++
		} else if isConflict {
			conflictCopies++
			if _, hasBatch := n["isBatchRoot"]; hasBatch {
				return fmt.Errorf("conflict copy %v still has isBatchRoot", n["id"])
			}
			if _, hasBatch := meta["isBatchRoot"]; hasBatch {
				return fmt.Errorf("conflict copy %v still has metadata.isBatchRoot", n["id"])
			}
		}
		nodeSummaries = append(nodeSummaries, map[string]any{
			"id":                     n["id"],
			"type":                   nodeType,
			"title":                  n["title"],
			"parentId":               parentID,
			"frameCollapsed":         frameCollapsed,
			"hiddenByCollapsedFrame": hiddenByCollapsedFrame,
			"conflictCopy":           isConflict,
			"content":                meta["content"],
		})
	}

	refs := map[string]struct{}{}
	_ = assets.CollectOwnedDocumentReferences(proj.PayloadJSON, refs)
	resourceChecks := make([]map[string]any, 0, len(refs))
	for _, rid := range assets.SortedIDs(refs) {
		var res model.Resource
		if err := db.Where("id = ? AND user_id = ?", rid, userID).First(&res).Error; err != nil {
			return fmt.Errorf("missing resource row %s: %w", rid, err)
		}
		f, err := fileStore.Open(res.ObjectKey)
		if err != nil {
			return fmt.Errorf("missing file for resource %s (%s): %w", rid, res.ObjectKey, err)
		}
		h := sha256.New()
		n, copyErr := io.Copy(h, f)
		_ = f.Close()
		if copyErr != nil {
			return copyErr
		}
		resourceChecks = append(resourceChecks, map[string]any{
			"resourceId": rid,
			"objectKey":  res.ObjectKey,
			"sizeBytes":  n,
			"sha256":     hex.EncodeToString(h.Sum(nil)),
		})
	}

	var state model.CloudSyncCanvasState
	_ = db.Where("canvas_id = ? AND user_id = ?", cf.canvasID, userID).First(&state).Error

	return printJSON(map[string]any{
		"canvasId":           proj.ID,
		"title":              proj.Title,
		"localRevision":      proj.Revision,
		"lastSyncedCloudRev": state.LastSyncedCloudRev,
		"nodeCount":          len(doc.Nodes),
		"conflictFrames":     conflictFrames,
		"conflictCopies":     conflictCopies,
		"nodes":              nodeSummaries,
		"resources":          resourceChecks,
	})
}
