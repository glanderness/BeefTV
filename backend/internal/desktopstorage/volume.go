package desktopstorage

import (
	"fmt"
	"strings"
)

const (
	// MinSuggestedDriveFreeBytes is the minimum free space required before
	// recommending a non-system fixed drive for default install or migration.
	MinSuggestedDriveFreeBytes uint64 = 10 << 30
	// MinMigrationHeadroomBytes adds safety headroom above the workspace size.
	MinMigrationHeadroomBytes uint64 = 16 << 20
)

type candidateDrive struct {
	Letter    byte
	Fixed     bool
	FreeBytes uint64
}

func driveLetterFromVolume(raw string) byte {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) == 0 {
		return 0
	}
	ch := trimmed[0]
	if ch >= 'a' && ch <= 'z' {
		ch -= 'a' - 'A'
	}
	if ch < 'A' || ch > 'Z' {
		return 0
	}
	if len(trimmed) >= 2 && trimmed[1] != ':' {
		return 0
	}
	return ch
}

func isPathOnSystemDrive(dataDir, systemDrive string) bool {
	sysLetter := driveLetterFromVolume(systemDrive)
	if sysLetter == 0 {
		sysLetter = 'C'
	}
	dataLetter := driveLetterFromVolume(dataDir)
	return dataLetter != 0 && dataLetter == sysLetter
}

func requiredMigrationFreeBytes(usedBytes int64) uint64 {
	var needed uint64
	if usedBytes > 0 {
		needed = uint64(usedBytes)
	}
	needed += MinMigrationHeadroomBytes
	if needed < MinSuggestedDriveFreeBytes {
		return MinSuggestedDriveFreeBytes
	}
	return needed
}

func selectPreferredNonSystemDrive(
	systemDrive string,
	usedBytes int64,
	candidates []candidateDrive,
	isUsable func(dir string) bool,
) (suggestedDir string, suggestedFreeBytes uint64) {
	sysLetter := driveLetterFromVolume(systemDrive)
	if sysLetter == 0 {
		sysLetter = 'C'
	}
	required := requiredMigrationFreeBytes(usedBytes)

	var bestLetter byte
	var bestFree uint64
	var bestDir string

	for _, drive := range candidates {
		letter := drive.Letter
		if letter >= 'a' && letter <= 'z' {
			letter -= 'a' - 'A'
		}
		if !drive.Fixed || letter < 'D' || letter > 'Z' || letter == sysLetter {
			continue
		}
		if drive.FreeBytes < required {
			continue
		}
		dir := fmt.Sprintf("%c:\\BeefTVData", letter)
		if isUsable != nil && !isUsable(dir) {
			continue
		}
		if letter == 'D' {
			return dir, drive.FreeBytes
		}
		if bestDir == "" || drive.FreeBytes > bestFree || (drive.FreeBytes == bestFree && letter < bestLetter) {
			bestLetter = letter
			bestFree = drive.FreeBytes
			bestDir = dir
		}
	}
	return bestDir, bestFree
}
