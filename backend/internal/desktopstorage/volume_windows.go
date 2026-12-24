//go:build windows

package desktopstorage

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// EvaluateMigrationSuggestion reports whether dataDir lives on the Windows
// system drive and, when so, returns the preferred writable non-system target
// following the shared policy: D: if fixed/writable with enough space, else the
// qualifying fixed non-system drive with the most free space.
func EvaluateMigrationSuggestion(dataDir string, usedBytes int64, exeDir string) (onSystemDrive bool, suggestedDir string, suggestedFreeBytes uint64) {
	systemDrive := strings.TrimSpace(os.Getenv("SystemDrive"))
	if systemDrive == "" {
		systemDrive = "C:"
	}
	onSystemDrive = isPathOnSystemDrive(filepath.Clean(dataDir), systemDrive)
	if !onSystemDrive {
		return false, "", 0
	}
	candidates := make([]candidateDrive, 0, 'Z'-'D'+1)
	for letter := byte('D'); letter <= 'Z'; letter++ {
		if letter == driveLetterFromVolume(systemDrive) {
			continue
		}
		root := fmt.Sprintf("%c:\\", letter)
		ptr, err := windows.UTF16PtrFromString(root)
		if err != nil {
			continue
		}
		if windows.GetDriveType(ptr) != windows.DRIVE_FIXED {
			continue
		}
		free, err := freeBytes(root)
		if err != nil {
			continue
		}
		candidates = append(candidates, candidateDrive{
			Letter:    letter,
			Fixed:     true,
			FreeBytes: free,
		})
	}
	suggestedDir, suggestedFreeBytes = selectPreferredNonSystemDrive(systemDrive, usedBytes, candidates, func(dir string) bool {
		return isCandidateDataDirUsable(dir, dataDir, exeDir)
	})
	return true, suggestedDir, suggestedFreeBytes
}

func isCandidateDataDirUsable(candidate, dataDir, exeDir string) bool {
	if strings.TrimSpace(candidate) == "" {
		return false
	}
	if strings.TrimSpace(dataDir) != "" {
		if overlaps, err := Overlaps(dataDir, candidate); err != nil || overlaps {
			return false
		}
	}
	if strings.TrimSpace(exeDir) != "" {
		if overlaps, err := Overlaps(exeDir, candidate); err != nil || overlaps {
			return false
		}
	}
	created := false
	info, err := os.Stat(candidate)
	if err == nil {
		if !info.IsDir() {
			return false
		}
		entries, readErr := os.ReadDir(candidate)
		if readErr != nil || hasUserEntries(entries) {
			return false
		}
	} else if os.IsNotExist(err) {
		if mkErr := os.Mkdir(candidate, 0o700); mkErr != nil {
			return false
		}
		created = true
	} else {
		return false
	}
	if created {
		defer os.Remove(candidate)
	}
	probe, err := os.CreateTemp(candidate, ".beeftv-write-check-*")
	if err != nil {
		return false
	}
	probeName := probe.Name()
	closeErr := probe.Close()
	_ = os.Remove(probeName)
	return closeErr == nil
}
