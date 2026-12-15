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
