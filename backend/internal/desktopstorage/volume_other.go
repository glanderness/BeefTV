//go:build !windows

package desktopstorage

// EvaluateMigrationSuggestion reports whether dataDir lives on the Windows
// system drive and, when so, returns the preferred writable non-system target.
func EvaluateMigrationSuggestion(_ string, _ int64, _ string) (onSystemDrive bool, suggestedDir string, suggestedFreeBytes uint64) {
	return false, "", 0
}
