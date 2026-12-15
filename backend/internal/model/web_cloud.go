package model

import (
	"strings"
	"time"
)

const ResourceProviderCloudSync = "cloudsync"

// WebCloudResource stores lightweight resource metadata in ProfileWeb's
// PostgreSQL runtime index while media bytes remain exclusively in COS.
// SpaceKey scopes ownership to either personal ("u:<userId>") or Studio team
// ("t:<teamId>") so team members share access to resources referenced inside
// shared canvases without ever reading private personal resources.
type WebCloudResource struct {
	SpaceKey          string         `json:"spaceKey" gorm:"primaryKey;size:160;uniqueIndex:idx_web_cloud_resources_space_upload_key,priority:1;index:idx_web_cloud_resources_space_created,priority:1"`
	ResourceID        string         `json:"id" gorm:"primaryKey;size:36;index"`
	UploaderUserID    string         `json:"uploaderUserId" gorm:"index;size:36"`
	TeamID            string         `json:"teamId,omitempty" gorm:"index;size:128"`
	Kind              string         `json:"kind" gorm:"size:24"`
	Status            ResourceStatus `json:"status" gorm:"index;size:24"`
	SHA256            string         `json:"sha256" gorm:"index;size:64"`
	ObjectKey         string         `json:"objectKey" gorm:"size:255"`
	MimeType          string         `json:"mimeType" gorm:"size:120"`
	Size              int64          `json:"size"`
	Width             int            `json:"width"`
	Height            int            `json:"height"`
	DurationMs        int64          `json:"durationMs"`
	UploadKey         *string        `json:"-" gorm:"size:64;uniqueIndex:idx_web_cloud_resources_space_upload_key,priority:2"`
	PlaybackStatus    string         `json:"playbackStatus" gorm:"size:24"`
	PlaybackObjectKey string         `json:"playbackObjectKey" gorm:"size:512"`
	PosterObjectKey   string         `json:"posterObjectKey,omitempty" gorm:"size:512"`
	PlaybackError     string         `json:"playbackError" gorm:"type:text"`
	Error             string         `json:"error"`
	CreatedAt         time.Time      `json:"createdAt" gorm:"index;index:idx_web_cloud_resources_space_created,priority:2"`
	UpdatedAt         time.Time      `json:"updatedAt"`
}

func (WebCloudResource) TableName() string { return "web_cloud_resources" }

// ToModelResource projects the metadata row into the canonical Resource DTO
// consumed by handlers, canvas validation, and generation runtime ports.
func (r WebCloudResource) ToModelResource(requestUserID string) Resource {
	owner := strings.TrimSpace(requestUserID)
	if owner == "" {
		owner = strings.TrimSpace(r.UploaderUserID)
	}
	return Resource{
		ID:                r.ResourceID,
		UserID:            owner,
		Kind:              r.Kind,
		Status:            r.Status,
		Provider:          ResourceProviderCloudSync,
		Bucket:            r.TeamID,
		ObjectKey:         r.ObjectKey,
		MimeType:          r.MimeType,
		Size:              r.Size,
		Width:             r.Width,
		Height:            r.Height,
		DurationMs:        r.DurationMs,
		ETag:              r.SHA256,
		PlaybackStatus:    r.PlaybackStatus,
		PlaybackObjectKey: r.PlaybackObjectKey,
		PlaybackError:     r.PlaybackError,
		UploadKey:         r.UploadKey,
		Error:             r.Error,
		CreatedAt:         r.CreatedAt,
		UpdatedAt:         r.UpdatedAt,
	}
}

// WebCloudCanvasFolder persists lightweight space-scoped canvas library folder
// metadata (including newly created empty folders and optional cover resource ID)
// before a folder is assigned to a remote canvas on beeftv.cn.
type WebCloudCanvasFolder struct {
	SpaceKey        string    `json:"-" gorm:"primaryKey;size:160;index:idx_web_cloud_folders_space_updated,priority:1"`
	FolderID        string    `json:"id" gorm:"primaryKey;size:80"`
	Name            string    `json:"name" gorm:"size:120"`
	CoverResourceID string    `json:"coverResourceId,omitempty" gorm:"size:36"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt" gorm:"index:idx_web_cloud_folders_space_updated,priority:2"`
}

func (WebCloudCanvasFolder) TableName() string { return "web_cloud_canvas_folders" }

// WebCloudCanvasArchive stores the lightweight UI archive flag per cloud canvas
// without maintaining a second copy of canvas documents in PostgreSQL.
type WebCloudCanvasArchive struct {
	SpaceKey   string    `json:"-" gorm:"primaryKey;size:160"`
	CanvasID   string    `json:"canvasId" gorm:"primaryKey;size:80"`
	ArchivedAt time.Time `json:"archivedAt" gorm:"not null"`
}

func (WebCloudCanvasArchive) TableName() string { return "web_cloud_canvas_archives" }
