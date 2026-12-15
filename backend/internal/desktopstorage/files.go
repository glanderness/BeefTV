package desktopstorage

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Only owned scratch/regenerable cache directories are skipped during workspace
// migration. Other cache files and .tmp files may be durable data and must still
// be copied and verified.
func skipScratch(root, path string, entry fs.DirEntry) bool {
	if !entry.IsDir() {
		return false
	}
	return path == filepath.Join(root, "cache", "tmp") ||
		path == filepath.Join(root, "cache", "previews")
}

// skipOSMetadata skips Finder / AppleDouble metadata files (.DS_Store, ._*) that
// macOS automatically materializes on ExFAT/FAT32 volumes during directory writes.
func skipOSMetadata(entry fs.DirEntry) bool {
	if entry.IsDir() {
		return false
	}
	name := entry.Name()
	return name == ".DS_Store" || strings.HasPrefix(name, "._")
}

func openMigrationFile(path string) (*os.File, error) {
	for attempt := 0; ; attempt++ {
		file, err := os.Open(path)
		if fileInUse(err) && attempt == 2 {
			return nil, fmt.Errorf("文件仍在使用中，请关闭其他 BeefTV 窗口后重试: %w", err)
		}
		if err == nil || !fileInUse(err) || attempt == 2 {
			return file, err
		}
		time.Sleep(time.Duration(attempt+1) * 100 * time.Millisecond)
	}
}

func readLocationFile(path string) ([]byte, error) {
	for attempt := 0; ; attempt++ {
		body, err := os.ReadFile(path)
		if err == nil || !fileInUse(err) || attempt == 2 {
			return body, err
		}
		time.Sleep(time.Duration(attempt+1) * 80 * time.Millisecond)
	}
}
