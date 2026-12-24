package desktopstorage

import (
	"testing"
)

func TestIsPathOnSystemDrive(t *testing.T) {
	if !isPathOnSystemDrive(`C:\Users\demo\AppData\Roaming\BeefTV`, "C:") {
		t.Fatal("expected C: path to match C: system drive")
	}
	if !isPathOnSystemDrive(`c:\BeefTV`, "C:") {
		t.Fatal("expected lowercase c: path to match C: system drive")
	}
	if isPathOnSystemDrive(`D:\BeefTVData`, "C:") {
		t.Fatal("expected D: path not to match C: system drive")
	}
	if !isPathOnSystemDrive(`D:\BeefTVData`, "D:") {
		t.Fatal("expected D: path to match D: system drive")
	}
}

func TestSelectPreferredNonSystemDrive(t *testing.T) {
	const gib = uint64(1 << 30)

	t.Run("prefers D when qualified even if E has more free space", func(t *testing.T) {
		dir, free := selectPreferredNonSystemDrive("C:", 2<<30, []candidateDrive{
			{Letter: 'D', Fixed: true, FreeBytes: 50 * gib},
			{Letter: 'E', Fixed: true, FreeBytes: 200 * gib},
		}, func(string) bool { return true })
		if dir != `D:\BeefTVData` || free != 50*gib {
			t.Fatalf("got (%q, %d), want (D:\\BeefTVData, %d)", dir, free, 50*gib)
		}
	})

	t.Run("falls back to largest qualifying fixed drive when D is removable, small, or unusable", func(t *testing.T) {
		for _, badD := range []candidateDrive{
			{Letter: 'D', Fixed: false, FreeBytes: 100 * gib},
			{Letter: 'D', Fixed: true, FreeBytes: 5 * gib},
			{Letter: 'D', Fixed: true, FreeBytes: 80 * gib},
		} {
			dir, free := selectPreferredNonSystemDrive("C:", 1<<30, []candidateDrive{
				badD,
				{Letter: 'E', Fixed: true, FreeBytes: 60 * gib},
				{Letter: 'F', Fixed: true, FreeBytes: 120 * gib},
			}, func(candidate string) bool {
				return !(badD.FreeBytes == 80*gib && candidate == `D:\BeefTVData`)
			})
			if dir != `F:\BeefTVData` || free != 120*gib {
				t.Fatalf("badD=%+v got (%q, %d), want (F:\\BeefTVData, %d)", badD, dir, free, 120*gib)
			}
		}
	})

	t.Run("requires free space above workspace size plus headroom", func(t *testing.T) {
		dir, free := selectPreferredNonSystemDrive("C:", 20<<30, []candidateDrive{
			{Letter: 'D', Fixed: true, FreeBytes: 15 * gib},
			{Letter: 'E', Fixed: true, FreeBytes: 25 * gib},
		}, func(string) bool { return true })
		if dir != `E:\BeefTVData` || free != 25*gib {
			t.Fatalf("got (%q, %d), want (E:\\BeefTVData, %d)", dir, free, 25*gib)
		}
	})

	t.Run("returns empty when no non-system fixed drive qualifies", func(t *testing.T) {
		dir, free := selectPreferredNonSystemDrive("C:", 1<<30, []candidateDrive{
			{Letter: 'D', Fixed: false, FreeBytes: 500 * gib},
			{Letter: 'E', Fixed: true, FreeBytes: 2 * gib},
		}, func(string) bool { return true })
		if dir != "" || free != 0 {
			t.Fatalf("got (%q, %d), want empty", dir, free)
		}
	})

	t.Run("skips system drive if system drive is D", func(t *testing.T) {
		dir, free := selectPreferredNonSystemDrive("D:", 1<<30, []candidateDrive{
			{Letter: 'D', Fixed: true, FreeBytes: 500 * gib},
			{Letter: 'E', Fixed: true, FreeBytes: 40 * gib},
		}, func(string) bool { return true })
		if dir != `E:\BeefTVData` || free != 40*gib {
			t.Fatalf("got (%q, %d), want (E:\\BeefTVData, %d)", dir, free, 40*gib)
		}
	})

	t.Run("rejects candidate overlapping exeDir via usability callback", func(t *testing.T) {
		dir, free := selectPreferredNonSystemDrive("C:", 1<<30, []candidateDrive{
			{Letter: 'D', Fixed: true, FreeBytes: 100 * gib},
			{Letter: 'E', Fixed: true, FreeBytes: 80 * gib},
		}, func(candidate string) bool {
			return candidate != `D:\BeefTVData`
		})
		if dir != `E:\BeefTVData` || free != 80*gib {
			t.Fatalf("got (%q, %d), want (E:\\BeefTVData, %d)", dir, free, 80*gib)
		}
	})
}
