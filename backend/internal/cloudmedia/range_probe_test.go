package cloudmedia

import (
	"context"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"infinite-canvas/backend/internal/playback"
)

func buildMP4Box(typ string, payload []byte) []byte {
	out := make([]byte, 8+len(payload))
	binary.BigEndian.PutUint32(out[0:4], uint32(len(out)))
	copy(out[4:8], typ)
	copy(out[8:], payload)
	return out
}

func buildSyntheticVideoWithFourCC(width, height int, durationMs int64, fourcc string, mdatPadding int) []byte {
	ftypPayload := make([]byte, 8)
	copy(ftypPayload[:4], "isom")

	tkhd := make([]byte, 84)
	binary.BigEndian.PutUint32(tkhd[12:16], 1)
	binary.BigEndian.PutUint32(tkhd[76:80], uint32(width)<<16)
	binary.BigEndian.PutUint32(tkhd[80:84], uint32(height)<<16)

	mdhd := make([]byte, 24)
	binary.BigEndian.PutUint32(mdhd[12:16], 1000)
	binary.BigEndian.PutUint32(mdhd[16:20], uint32(durationMs))

	hdlrPayload := make([]byte, 21)
	copy(hdlrPayload[8:12], "vide")

	stsdPayload := make([]byte, 16)
	binary.BigEndian.PutUint32(stsdPayload[4:8], 1)
	binary.BigEndian.PutUint32(stsdPayload[8:12], 8)
	copy(stsdPayload[12:16], fourcc)

	minf := buildMP4Box("minf", buildMP4Box("stbl", buildMP4Box("stsd", stsdPayload)))
	mdiaPayload := append(append(buildMP4Box("hdlr", hdlrPayload), buildMP4Box("mdhd", mdhd)...), minf...)
	trak := buildMP4Box("trak", append(buildMP4Box("tkhd", tkhd), buildMP4Box("mdia", mdiaPayload)...))
	moov := buildMP4Box("moov", trak)

	ftyp := buildMP4Box("ftyp", ftypPayload)
	if mdatPadding <= 0 {
		return append(ftyp, moov...)
	}
	// Put moov AFTER mdat to exercise tail Range probing.
	mdat := buildMP4Box("mdat", make([]byte, mdatPadding))
	return append(append(ftyp, mdat...), moov...)
}

func TestProbeRemoteVideoBoundedRangesAndCodecs(t *testing.T) {
	for _, tc := range []struct {
		name      string
		fourcc    string
		wantCodec string
		mdatBytes int
	}{
		{"h264_avc1_faststart", "avc1", playback.CodecH264, 0},
		{"h264_avc3_tail_moov", "avc3", playback.CodecH264, 256 << 10},
		{"h265_hvc1_tail_moov", "hvc1", playback.CodecH265, 192 << 10},
		{"h265_hev1_faststart", "hev1", playback.CodecH265, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mp4 := buildSyntheticVideoWithFourCC(1280, 720, 4200, tc.fourcc, tc.mdatBytes)
			var reqs atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				reqs.Add(1)
				hdr := r.Header.Get("Range")
				if !strings.HasPrefix(hdr, "bytes=") {
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write(mp4)
					return
				}
				parts := strings.SplitN(strings.TrimPrefix(hdr, "bytes="), "-", 2)
				start, _ := strconv.Atoi(parts[0])
				end, _ := strconv.Atoi(parts[1])
				if end >= len(mp4) {
					end = len(mp4) - 1
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(mp4)))
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(mp4[start : end+1])
			}))
			defer srv.Close()

			w, h, durMs, codec, err := ProbeRemoteVideo(context.Background(), srv.Client(), srv.URL, int64(len(mp4)))
			if err != nil {
				t.Fatalf("ProbeRemoteVideo: %v", err)
			}
			if w != 1280 || h != 720 || durMs != 4200 || codec != tc.wantCodec {
				t.Fatalf("got %dx%d dur=%d codec=%q, want 1280x720 dur=4200 codec=%q", w, h, durMs, codec, tc.wantCodec)
			}
			if reqs.Load() > maxRangeFetches {
				t.Fatalf("exceeded maxRangeFetches: %d > %d", reqs.Load(), maxRangeFetches)
			}
		})
	}
}

func TestRangeReaderAtRejects200OKOnNonZeroChunk(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(make([]byte, int(rangeChunkBytes)*2))
	}))
	defer srv.Close()

	rr := &rangeReaderAt{
		ctx:    context.Background(),
		client: srv.Client(),
		url:    srv.URL,
		size:   rangeChunkBytes * 2,
	}
	buf := make([]byte, 16)
	if _, err := rr.ReadAt(buf, rangeChunkBytes); err == nil {
		t.Fatal("expected error when origin returns 200 OK instead of 206 Partial Content for chunkIdx > 0")
	}
}
