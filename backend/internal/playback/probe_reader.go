package playback

import (
	"encoding/binary"
	"io"
)

// ProbeVideoReader reads only bounded MP4 metadata, never the large mdat body.
// It accepts the seekable/spooled source already used by direct uploads.
func ProbeVideoReader(source io.ReaderAt, size int64) (int, int, int64) {
	data, _, ok := readMoovBoxAt(source, size)
	if !ok {
		return 0, 0, 0
	}
	return ProbeGeneratedVideoMedia(data)
}

// ProbeCodecReader parses the first video sample-entry fourcc from a seekable
// or HTTP-Range MP4 ReaderAt without touching local files or external binaries.
func ProbeCodecReader(source io.ReaderAt, size int64) string {
	_, payload, ok := readMoovBoxAt(source, size)
	if !ok {
		return ""
	}
	return codecFromMoov(payload)
}

// ProbeVideoFPSReader parses the average frame rate of the first video track
// from a bounded MP4 moov box without loading mdat into memory.
func ProbeVideoFPSReader(source io.ReaderAt, size int64) float64 {
	_, moov, ok := readMoovBoxAt(source, size)
	if !ok {
		return 0
	}
	for _, track := range Payloads(moov, "trak") {
		if TrackHandler(track) != "vide" {
			continue
		}
		mdia := FirstPayload(track, 0, len(track), "mdia")
		mdhd := FirstPayload(mdia, 0, len(mdia), "mdhd")
		minf := FirstPayload(mdia, 0, len(mdia), "minf")
		stbl := FirstPayload(minf, 0, len(minf), "stbl")
		if len(mdhd) == 0 {
			continue
		}
		var scaleAt int
		switch mdhd[0] {
		case 0:
			scaleAt = 12
		case 1:
			scaleAt = 20
		default:
			continue
		}
		if len(mdhd) < scaleAt+4 {
			continue
		}
		scale := binary.BigEndian.Uint32(mdhd[scaleAt : scaleAt+4])
		if scale == 0 {
			continue
		}
		stts := FirstPayload(stbl, 0, len(stbl), "stts")
		if len(stts) < 8 {
			continue
		}
		entries := uint64(binary.BigEndian.Uint32(stts[4:8]))
		if entries > uint64((len(stts)-8)/8) {
			continue
		}
		var samples, ticks float64
		valid := true
		for i := uint64(0); i < entries; i++ {
			at := 8 + int(i)*8
			count := binary.BigEndian.Uint32(stts[at : at+4])
			delta := binary.BigEndian.Uint32(stts[at+4 : at+8])
			if count > 0 && delta == 0 {
				valid = false
				break
			}
			samples += float64(count)
			ticks += float64(count) * float64(delta)
		}
		if valid && ticks > 0 {
			return samples * float64(scale) / ticks
		}
	}
	return 0
}

func readMoovBoxAt(source io.ReaderAt, size int64) ([]byte, []byte, bool) {
	if source == nil || size < 8 {
		return nil, nil, false
	}
	for offset := int64(0); offset+8 <= size; {
		kind, boxSize, err := readMP4BoxHeaderAt(source, offset)
		if err != nil || boxSize > size-offset {
			return nil, nil, false
		}
		if kind == "moov" {
			if boxSize > probeMaxMoov {
				return nil, nil, false
			}
			data := make([]byte, boxSize)
			if _, err := source.ReadAt(data, offset); err != nil {
				return nil, nil, false
			}
			hdrLen := 8
			// Normalize an extended-size box to the parser's ordinary moov form.
			if binary.BigEndian.Uint32(data[:4]) == 1 {
				if len(data) < 16 {
					return nil, nil, false
				}
				copy(data[8:], data[16:])
				data = data[:len(data)-8]
				binary.BigEndian.PutUint32(data[:4], uint32(len(data)))
			}
			if len(data) <= hdrLen {
				return nil, nil, false
			}
			return data, data[hdrLen:], true
		}
		offset += boxSize
	}
	return nil, nil, false
}
