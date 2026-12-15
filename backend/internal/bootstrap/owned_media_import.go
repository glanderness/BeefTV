package bootstrap

import (
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type ImportedLocalModel struct {
	ResourceID string
	FileName   string
	MimeType   string
	Size       int64
	PublicURL  string
}

func (r *Runtime) ImportLocalModelFile(sourcePath string) (ImportedLocalModel, error) {
	if r == nil || r.service == nil {
		return ImportedLocalModel{}, errors.New("本地后端尚未就绪")
	}
	trimmed := strings.TrimSpace(sourcePath)
	if trimmed == "" {
		return ImportedLocalModel{}, errors.New("没有选择 3D 模型文件")
	}
	cleanPath := filepath.Clean(trimmed)
	ext := strings.ToLower(filepath.Ext(cleanPath))
	if ext != ".glb" && ext != ".gltf" {
		return ImportedLocalModel{}, errors.New("仅支持导入 .glb 或 .gltf 格式的 3D 模型")
	}
	file, err := os.Open(cleanPath)
	if err != nil {
		return ImportedLocalModel{}, errors.New("无法读取所选 3D 模型文件")
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		return ImportedLocalModel{}, errors.New("无法读取所选 3D 模型文件")
	}
	if stat.IsDir() {
		return ImportedLocalModel{}, errors.New("请选择 3D 模型文件而不是文件夹")
	}
	if !stat.Mode().IsRegular() {
		return ImportedLocalModel{}, errors.New("仅支持导入常规 3D 模型文件")
	}
	if stat.Size() <= 0 {
		return ImportedLocalModel{}, errors.New("所选 3D 模型文件为空")
	}
	owner, err := r.service.LocalWorkspaceOwner()
	if err != nil {
		return ImportedLocalModel{}, err
	}
	fileName := filepath.Base(cleanPath)
	resource, err := r.service.UploadResourceFile(owner.ID, fileName, stat.Size(), "file", 0, 0, 0, file)
	if err != nil {
		return ImportedLocalModel{}, err
	}
	mimeType := "model/gltf-binary"
	if ext == ".gltf" {
		mimeType = "model/gltf+json"
	}
	size := resource.Size
	if size <= 0 {
		size = stat.Size()
	}
	return ImportedLocalModel{
		ResourceID: resource.ID,
		FileName:   fileName,
		MimeType:   mimeType,
		Size:       size,
		PublicURL:  strings.TrimSpace(resource.PublicURL),
	}, nil
}

type ImportedLocalImage struct {
	ResourceID string
	FileName   string
	MimeType   string
	Size       int64
	Width      int
	Height     int
	PublicURL  string
}

var allowedLocalImageExtensions = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
	".bmp":  "image/bmp",
	".avif": "image/avif",
	".tif":  "image/tiff",
	".tiff": "image/tiff",
}

func (r *Runtime) ImportLocalImageFile(sourcePath string) (ImportedLocalImage, error) {
	if r == nil || r.service == nil {
		return ImportedLocalImage{}, errors.New("本地后端尚未就绪")
	}
	trimmed := strings.TrimSpace(sourcePath)
	if trimmed == "" {
		return ImportedLocalImage{}, errors.New("没有选择图片文件")
	}
	cleanPath := filepath.Clean(trimmed)
	ext := strings.ToLower(filepath.Ext(cleanPath))
	fallbackMime, ok := allowedLocalImageExtensions[ext]
	if !ok {
		return ImportedLocalImage{}, errors.New("仅支持导入常见图片格式（png/jpg/webp/gif/bmp/avif/tiff）")
	}
	file, err := os.Open(cleanPath)
	if err != nil {
		return ImportedLocalImage{}, errors.New("无法读取所选图片文件")
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		return ImportedLocalImage{}, errors.New("无法读取所选图片文件")
	}
	if stat.IsDir() {
		return ImportedLocalImage{}, errors.New("请选择图片文件而不是文件夹")
	}
	if !stat.Mode().IsRegular() {
		return ImportedLocalImage{}, errors.New("仅支持导入常规图片文件")
	}
	if stat.Size() <= 0 {
		return ImportedLocalImage{}, errors.New("所选图片文件为空")
	}

	var sniff [512]byte
	n, readErr := file.Read(sniff[:])
	if readErr != nil && n == 0 {
		return ImportedLocalImage{}, errors.New("无法读取所选图片文件")
	}
	detected := http.DetectContentType(sniff[:n])
	mimeType := fallbackMime
	if strings.HasPrefix(detected, "image/") {
		mimeType = detected
	}
	if _, err := file.Seek(0, 0); err != nil {
		return ImportedLocalImage{}, errors.New("无法读取所选图片文件")
	}
	var width, height int
	if cfg, _, decodeErr := image.DecodeConfig(file); decodeErr == nil {
		width = cfg.Width
		height = cfg.Height
	}
	if _, err := file.Seek(0, 0); err != nil {
		return ImportedLocalImage{}, errors.New("无法读取所选图片文件")
	}
	owner, err := r.service.LocalWorkspaceOwner()
	if err != nil {
		return ImportedLocalImage{}, err
	}
	fileName := filepath.Base(cleanPath)
	resource, err := r.service.UploadResourceFile(owner.ID, fileName, stat.Size(), "image", width, height, 0, file)
	if err != nil {
		return ImportedLocalImage{}, err
	}
	size := resource.Size
	if size <= 0 {
		size = stat.Size()
	}
	return ImportedLocalImage{
		ResourceID: resource.ID,
		FileName:   fileName,
		MimeType:   mimeType,
		Size:       size,
		Width:      width,
		Height:     height,
		PublicURL:  strings.TrimSpace(resource.PublicURL),
	}, nil
}
