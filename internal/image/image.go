// Package image provides utilities for processing image files, including
// retrieving image dimensions and creating thumbnails.
package image

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"io"
	"math"

	"github.com/HugoSmits86/nativewebp"
	"github.com/disintegration/imaging"
	"github.com/gabriel-vasile/mimetype"

	// Registers the WebP decoder with image.Decode, which imaging.Decode uses.
	_ "golang.org/x/image/webp"
)

const (
	// llmMaxDim caps an image's longest edge before it is sent to a vision model.
	llmMaxDim      = 1568
	llmJPEGQuality = 85
	// maxDecodePixels bounds width*height read from the header, blocking a small file that declares huge dimensions. 25 MP is ~100 MB of RGBA per agent worker.
	maxDecodePixels = 25_000_000
	// AvatarMaxDim caps an avatar's longest edge. The largest render is the 128px `lg` variant, at up to 4x DPI.
	AvatarMaxDim       = 512
	avatarJPEGQuality  = 85
	previewMaxDim      = 4096
	previewMaxPixels   = 4_000_000
	previewMaxBytes    = 512 << 10
	previewFallbackDim = 1200
)

var (
	Exts         = []string{"gif", "png", "jpg", "jpeg", "webp"}
	DefThumbSize = 150
	ThumbPrefix  = "thumb_"
)

// IsImageByContent returns true when the file's magic bytes identify it as one
// of the raster formats this package can decode. Used as a fallback when the
// filename has no extension or an unreliable one (e.g. attachments arriving
// through email without proper file extensions).
func IsImageByContent(r io.ReadSeeker) bool {
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return false
	}
	defer r.Seek(0, io.SeekStart)
	mtype, err := mimetype.DetectReader(r)
	if err != nil {
		return false
	}
	switch mtype.String() {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return true
	}
	return false
}

// GetDimensions returns the width and height of the image in the provided file without decoding the bitmap.
func GetDimensions(r io.Reader) (int, int, error) {
	cfg, _, err := image.DecodeConfig(r)
	if err != nil {
		return 0, 0, err
	}
	return cfg.Width, cfg.Height, nil
}

// CreateThumb generates a thumbnail of the given image file with the specified maximum dimension.
// The thumbnail's width will be resized to `thumbPxSize` while maintaining the aspect ratio.
func CreateThumb(thumbPxSize int, r io.ReadSeeker) (*bytes.Reader, error) {
	cfg, _, err := image.DecodeConfig(r)
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxDecodePixels/cfg.Height {
		return nil, fmt.Errorf("invalid or too-large image dimensions %dx%d", cfg.Width, cfg.Height)
	}
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	img, err := imaging.Decode(r, imaging.AutoOrientation(true))
	if err != nil {
		return nil, err
	}

	thumb := imaging.Resize(img, thumbPxSize, 0, imaging.Lanczos)
	var out bytes.Buffer
	if err := imaging.Encode(&out, thumb, imaging.PNG); err != nil {
		return nil, err
	}

	return bytes.NewReader(out.Bytes()), nil
}

type Preview struct {
	Data        []byte
	ContentType string
}

// CreatePreview returns a smaller viewing rendition of a supported still image.
func CreatePreview(r io.ReadSeeker) (Preview, error) {
	cfg, format, err := image.DecodeConfig(r)
	if err != nil {
		return Preview{}, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxDecodePixels/cfg.Height {
		return Preview{}, fmt.Errorf("invalid or too-large image dimensions %dx%d", cfg.Width, cfg.Height)
	}
	if !isStillPreviewFormat(r, format) {
		return Preview{}, fmt.Errorf("unsupported preview image format %s", format)
	}
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return Preview{}, err
	}
	img, err := imaging.Decode(r, imaging.AutoOrientation(true))
	if err != nil {
		return Preview{}, err
	}
	// Preserve the width of tall screenshots within a bounded pixel budget.
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	scale := min(1, float64(previewMaxDim)/float64(max(w, h)), math.Sqrt(float64(previewMaxPixels)/float64(w*h)))
	view := imaging.Resize(img, max(1, int(float64(w)*scale)), max(1, int(float64(h)*scale)), imaging.Lanczos)
	opaque := view.Opaque()
	if !opaque || (format != "jpeg" && previewHasLimitedColors(view)) {
		if preview, err := encodePreview(view, true, 0); err == nil && len(preview.Data) <= previewMaxBytes {
			return preview, nil
		}
	}
	if opaque {
		if preview, err := encodePreview(view, false, 88); err == nil && len(preview.Data) <= previewMaxBytes {
			return preview, nil
		}
	}
	if !opaque && max(view.Bounds().Dx(), view.Bounds().Dy()) <= previewFallbackDim {
		return Preview{}, fmt.Errorf("encoded preview exceeds %d bytes or encoding failed", previewMaxBytes)
	}
	view = imaging.Fit(view, previewFallbackDim, previewFallbackDim, imaging.Lanczos)
	preview, err := encodePreview(view, !opaque, 80)
	if err != nil {
		return Preview{}, err
	}
	if len(preview.Data) > previewMaxBytes {
		return Preview{}, fmt.Errorf("encoded preview exceeds %d bytes", previewMaxBytes)
	}
	return preview, nil
}

// Screenshots and diagrams often use a much smaller set of colors than photos.
// A bounded sample avoids encoding every photographic image twice.
func previewHasLimitedColors(view *image.NRGBA) bool {
	const samples, maxColors = 32, 256
	colors := make(map[color.NRGBA]struct{})
	width, height := view.Bounds().Dx(), view.Bounds().Dy()
	for y := range samples {
		for x := range samples {
			colors[view.NRGBAAt(x*width/samples, y*height/samples)] = struct{}{}
			if len(colors) > maxColors {
				return false
			}
		}
	}
	return true
}

func encodePreview(view *image.NRGBA, lossless bool, quality int) (Preview, error) {
	var (
		out         bytes.Buffer
		contentType = "image/jpeg"
		err         error
	)
	if lossless {
		contentType = "image/webp"
		err = nativewebp.Encode(&out, view, &nativewebp.Options{CompressionLevel: nativewebp.BestSpeed})
	} else {
		err = imaging.Encode(&out, view, imaging.JPEG, imaging.JPEGQuality(quality))
	}
	if err != nil {
		return Preview{}, err
	}
	return Preview{Data: out.Bytes(), ContentType: contentType}, nil
}

func isStillPreviewFormat(r io.ReadSeeker, format string) bool {
	switch format {
	case "jpeg":
		return true
	case "png":
		if _, err := r.Seek(8, io.SeekStart); err != nil {
			return false
		}
		var header [8]byte
		// APNG must put acTL before IDAT. Bound the number of chunks to examine.
		for range 256 {
			if _, err := io.ReadFull(r, header[:]); err != nil {
				return false
			}
			switch string(header[4:]) {
			case "acTL":
				return false
			case "IDAT":
				return true
			}
			if _, err := r.Seek(int64(binary.BigEndian.Uint32(header[:4]))+4, io.SeekCurrent); err != nil {
				return false
			}
		}
	case "webp":
		if _, err := r.Seek(12, io.SeekStart); err != nil {
			return false
		}
		var header [9]byte
		if _, err := io.ReadFull(r, header[:]); err == nil {
			// The first byte of a VP8X chunk contains its animation flag.
			return string(header[:4]) != "VP8X" || header[8]&0x02 == 0
		}
	}
	return false
}

// EncodeForLLM decodes an image, downscales its longest edge to at most llmMaxDim, re-encodes it as
// JPEG, and returns the base64 payload plus media type for a vision model request.
func EncodeForLLM(content []byte) (data string, mediaType string, err error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(content))
	if err != nil {
		return "", "", err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxDecodePixels/cfg.Height {
		return "", "", fmt.Errorf("invalid or too-large image dimensions %dx%d", cfg.Width, cfg.Height)
	}
	img, err := imaging.Decode(bytes.NewReader(content))
	if err != nil {
		return "", "", err
	}
	img = imaging.Fit(img, llmMaxDim, llmMaxDim, imaging.Lanczos)
	var out bytes.Buffer
	if err := imaging.Encode(&out, img, imaging.JPEG, imaging.JPEGQuality(llmJPEGQuality)); err != nil {
		return "", "", err
	}
	return base64.StdEncoding.EncodeToString(out.Bytes()), "image/jpeg", nil
}

// Downscale fits the image within maxDim on both edges and re-encodes it in its source format.
func Downscale(maxDim int, r io.ReadSeeker) (*bytes.Reader, error) {
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	cfg, format, err := image.DecodeConfig(r)
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxDecodePixels/cfg.Height {
		return nil, fmt.Errorf("invalid or too-large image dimensions %dx%d", cfg.Width, cfg.Height)
	}
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	// Re-encoding drops EXIF, so bake in the rotation the browser would otherwise have honoured.
	img, err := imaging.Decode(r, imaging.AutoOrientation(true))
	if err != nil {
		return nil, err
	}

	img = imaging.Fit(img, maxDim, maxDim, imaging.Lanczos)

	var out bytes.Buffer
	switch format {
	case "jpeg":
		err = imaging.Encode(&out, img, imaging.JPEG, imaging.JPEGQuality(avatarJPEGQuality))
	case "gif":
		err = imaging.Encode(&out, img, imaging.GIF)
	default:
		err = imaging.Encode(&out, img, imaging.PNG)
	}
	if err != nil {
		return nil, err
	}
	return bytes.NewReader(out.Bytes()), nil
}
