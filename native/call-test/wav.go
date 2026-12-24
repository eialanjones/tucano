package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/purpshell/meowcaller"
)

const maxWAVBytes = 64 << 20

// readWAV returns the samples of a 16 kHz mono 16-bit PCM file as little-endian bytes.
func readWAV(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxWAVBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxWAVBytes {
		return nil, errors.New("o arquivo é grande demais")
	}
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return nil, errors.New("não é um arquivo WAV")
	}
	formatOK := false
	for off := 12; off+8 <= len(data); {
		id := string(data[off : off+4])
		size := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		body := data[off+8:]
		if size >= 0 && size < len(body) {
			body = body[:size]
		}
		switch id {
		case "fmt ":
			if len(body) < 16 {
				return nil, errors.New("cabeçalho WAV incompleto")
			}
			format := binary.LittleEndian.Uint16(body[0:2])
			channels := binary.LittleEndian.Uint16(body[2:4])
			rate := binary.LittleEndian.Uint32(body[4:8])
			bits := binary.LittleEndian.Uint16(body[14:16])
			if (format != 1 && format != 0xfffe) || channels != 1 || rate != meowcaller.SampleRate || bits != 16 {
				return nil, fmt.Errorf("o WAV precisa ser PCM 16 kHz mono 16 bits (veio %d Hz, %d canal(is), %d bits)", rate, channels, bits)
			}
			formatOK = true
		case "data":
			if !formatOK {
				return nil, errors.New("WAV sem informação de formato")
			}
			return body[:len(body)&^1], nil
		}
		off += 8 + size + size&1
	}
	return nil, errors.New("WAV sem áudio")
}

func samplesFromBytes(pcm []byte) []int16 {
	out := make([]int16, len(pcm)/2)
	for i := range out {
		out[i] = int16(binary.LittleEndian.Uint16(pcm[2*i:]))
	}
	return out
}

func writeWAV(path string, samples []int16) error {
	dataLen := uint32(len(samples) * 2)
	buf := make([]byte, 44, 44+int(dataLen))
	copy(buf[0:], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:], 36+dataLen)
	copy(buf[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(buf[16:], 16)
	binary.LittleEndian.PutUint16(buf[20:], 1) // PCM
	binary.LittleEndian.PutUint16(buf[22:], 1) // mono
	binary.LittleEndian.PutUint32(buf[24:], meowcaller.SampleRate)
	binary.LittleEndian.PutUint32(buf[28:], meowcaller.SampleRate*2)
	binary.LittleEndian.PutUint16(buf[32:], 2)
	binary.LittleEndian.PutUint16(buf[34:], 16)
	copy(buf[36:], "data")
	binary.LittleEndian.PutUint32(buf[40:], dataLen)
	for _, s := range samples {
		buf = binary.LittleEndian.AppendUint16(buf, uint16(s))
	}
	return os.WriteFile(path, buf, 0o600)
}
