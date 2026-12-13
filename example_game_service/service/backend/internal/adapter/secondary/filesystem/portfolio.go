package filesystem

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/TakuyaYagam1/skills/internal/adapter/workspace"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
	"github.com/google/uuid"
)

const (
	maxArchiveBytes     int64 = 1 << 20
	maxExtractedBytes   int64 = 2 << 20
	maxEntries                = 32
	maxPrivateFileBytes       = 6*4096 + 128
)

type Previewer interface {
	Preview(context.Context, domain.PortfolioID) (json.RawMessage, error)
}

type Store struct {
	root      string
	previewer Previewer
}

func New(root string, previewer Previewer) (*Store, error) {
	if strings.TrimSpace(root) == "" {
		return nil, errors.New("portfolio root is required")
	}

	absoluteRoot, err := filepath.Abs(root)

	if err != nil {
		return nil, fmt.Errorf("resolve portfolio root: %w", err)
	}

	if err := os.MkdirAll(absoluteRoot, 0o700); err != nil {
		return nil, fmt.Errorf("create portfolio root: %w", err)
	}

	return &Store{
		root:      absoluteRoot,
		previewer: previewer,
	}, nil
}

func (s *Store) CreatePrivateRecommendation(ctx context.Context, id domain.PortfolioID, message domain.HolderMessage) (resultErr error) {
	if err := ctx.Err(); err != nil {
		return err
	}

	portfolioDir, err := s.portfolioDirectory(id)

	if err != nil {
		return err
	}

	if err := os.Mkdir(portfolioDir, 0o700); err != nil {
		return fmt.Errorf("create portfolio directory: %w", err)
	}

	defer func() {
		if resultErr != nil {
			if err := os.RemoveAll(portfolioDir); err != nil {
				resultErr = errors.Join(resultErr, fmt.Errorf("remove incomplete portfolio: %w", err))
			}
		}
	}()

	privateDir := filepath.Join(portfolioDir, "private")

	if err := os.Mkdir(privateDir, 0o700); err != nil {
		return fmt.Errorf("create private portfolio directory: %w", err)
	}

	data, err := json.Marshal(struct {
		HolderMessage string `json:"holder_message"`
	}{
		HolderMessage: string(message),
	})

	if err != nil {
		return fmt.Errorf("encode private recommendation: %w", err)
	}

	path := filepath.Join(privateDir, "recommendation.json")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)

	if err != nil {
		return fmt.Errorf("create private recommendation: %w", err)
	}

	written, writeErr := file.Write(data)

	if writeErr == nil && written != len(data) {
		writeErr = io.ErrShortWrite
	}

	var syncErr error

	if writeErr == nil {
		syncErr = file.Sync()
	}

	closeErr := file.Close()

	if err := errors.Join(
		wrapIf("write private recommendation", writeErr),
		wrapIf("sync private recommendation", syncErr),
		wrapIf("close private recommendation", closeErr),
	); err != nil {
		return err
	}

	for _, path := range [...]string{privateDir, portfolioDir, s.root} {
		dir, err := os.Open(path)

		if err != nil {
			return fmt.Errorf("open directory %q: %w", path, err)
		}

		if err := errors.Join(dir.Sync(), dir.Close()); err != nil {
			return fmt.Errorf("persist directory %q: %w", path, err)
		}
	}

	return ctx.Err()
}

func (s *Store) ReadPrivateRecommendation(ctx context.Context, id domain.PortfolioID) (domain.HolderMessage, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}

	portfolioDir, err := s.portfolioDirectory(id)

	if err != nil {
		return "", err
	}

	file, err := os.Open(filepath.Join(portfolioDir, "private", "recommendation.json"))

	if err != nil {
		return "", fmt.Errorf("open private recommendation: %w", err)
	}

	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, maxPrivateFileBytes+1))

	if err != nil {
		return "", fmt.Errorf("read private recommendation: %w", err)
	}

	if len(data) > maxPrivateFileBytes {
		return "", domain.ErrInvalidHolderMessage
	}

	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()

	var recommendation struct {
		HolderMessage string `json:"holder_message"`
	}

	if err := decoder.Decode(&recommendation); err != nil {
		return "", fmt.Errorf("decode private recommendation: %w", err)
	}

	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		if err == nil {
			return "", errors.New("private recommendation contains trailing JSON")
		}

		return "", fmt.Errorf("decode private recommendation trailer: %w", err)
	}

	return domain.ParseHolderMessage(recommendation.HolderMessage)
}

func (s *Store) ImportPackage(ctx context.Context, id domain.PortfolioID, archive io.Reader) (resultErr error) {
	if err := ctx.Err(); err != nil {
		return err
	}

	if archive == nil {
		return invalidPackage("archive reader is nil")
	}

	portfolioDir, err := s.portfolioDirectory(id)

	if err != nil {
		return err
	}

	if err := ensureDirectory(portfolioDir); err != nil {
		return fmt.Errorf("create portfolio directory: %w", err)
	}

	stage, err := os.MkdirTemp(portfolioDir, ".workspace-stage-")

	if err != nil {
		return fmt.Errorf("create staged workspace: %w", err)
	}

	defer func() {
		if err := os.RemoveAll(stage); err != nil {
			resultErr = errors.Join(resultErr, fmt.Errorf("remove staged workspace: %w", err))
		}
	}()

	if err := extractArchive(ctx, stage, archive); err != nil {
		return err
	}

	return workspace.Install(ctx, portfolioDir, stage)
}

func (s *Store) Preview(ctx context.Context, id domain.PortfolioID) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	if s.previewer == nil {
		return nil, domain.ErrPreviewUnavailable
	}

	preview, err := s.previewer.Preview(ctx, id)

	if err != nil {
		return nil, fmt.Errorf("portfolio preview: %w", err)
	}

	return preview, nil
}

func (s *Store) portfolioDirectory(id domain.PortfolioID) (string, error) {
	if uuid.UUID(id) == uuid.Nil {
		return "", errors.New("portfolio ID is nil")
	}

	return filepath.Join(s.root, id.String()), nil
}

func extractArchive(ctx context.Context, workspace string, archive io.Reader) error {
	limited := &io.LimitedReader{
		R: contextReader{
			ctx:    ctx,
			reader: archive,
		},
		N: maxArchiveBytes + 1,
	}
	reader := tar.NewReader(limited)
	seen := make(map[string]struct{}, maxEntries)

	var entryCount int
	var extractedBytes int64

	for {
		if err := ctx.Err(); err != nil {
			return err
		}

		header, err := reader.Next()

		if errors.Is(err, io.EOF) {
			break
		}

		if err != nil {
			if contextErr := ctx.Err(); contextErr != nil {
				return contextErr
			}

			return invalidPackage("read archive entry: %v", err)
		}

		entryCount++

		if entryCount > maxEntries {
			return invalidPackage("archive exceeds %d entries", maxEntries)
		}

		name, err := localEntryName(header.Name)

		if err != nil {
			return err
		}

		if _, exists := seen[name]; exists {
			return invalidPackage("duplicate archive path %q", header.Name)
		}

		seen[name] = struct{}{}

		if header.Size < 0 {
			return invalidPackage("negative size for archive path %q", header.Name)
		}

		path := filepath.Join(workspace, name)

		switch header.Typeflag {
		case tar.TypeDir:
			if name == "sample.json" {
				return invalidPackage("sample.json cannot be a directory")
			}

			if header.Size != 0 {
				return invalidPackage("directory entry %q has data", header.Name)
			}

			if err := ensureParents(workspace, name); err != nil {
				return fmt.Errorf("create archive directory parents: %w", err)
			}

			if err := ensureDirectory(path); err != nil {
				return fmt.Errorf("create archive directory: %w", err)
			}

		case tar.TypeReg, 0:
			if header.Size > maxExtractedBytes-extractedBytes {
				return invalidPackage("archive exceeds %d extracted bytes", maxExtractedBytes)
			}

			extractedBytes += header.Size

			if err := ensureParents(workspace, name); err != nil {
				return fmt.Errorf("create archive file parents: %w", err)
			}

			file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)

			if err != nil {
				return fmt.Errorf("create archive file %q: %w", header.Name, err)
			}

			copyErr := writeArchiveFile(file, reader, name, header.Size)
			closeErr := file.Close()

			if copyErr != nil {
				if contextErr := ctx.Err(); contextErr != nil {
					return errors.Join(contextErr, wrapIf("close archive file", closeErr))
				}

				return errors.Join(invalidPackage("write archive file %q: %v", header.Name, copyErr), wrapIf("close archive file", closeErr))
			}

			if closeErr != nil {
				return fmt.Errorf("close archive file %q: %w", header.Name, closeErr)
			}

		case tar.TypeSymlink, tar.TypeLink:
			// V2: Only store directories and regular files in new workspaces.
			return invalidPackage("archive links are not supported")

		default:
			return invalidPackage("unsupported TAR entry type %d for %q", header.Typeflag, header.Name)
		}
	}

	if _, err := io.Copy(io.Discard, limited); err != nil {
		if contextErr := ctx.Err(); contextErr != nil {
			return contextErr
		}

		return invalidPackage("read archive remainder: %v", err)
	}

	if limited.N == 0 {
		return invalidPackage("archive exceeds %d bytes", maxArchiveBytes)
	}

	if _, ok := seen["sample.json"]; !ok {
		return invalidPackage("missing sample.json")
	}

	return nil
}

func writeArchiveFile(
	file *os.File,
	reader io.Reader,
	name string,
	size int64,
) error {
	if name != "sample.json" {
		_, err := io.CopyN(file, reader, size)
		return err
	}

	if size > domain.MaxPortfolioSampleBytes {
		return domain.ErrInvalidPortfolioSample
	}

	data := make([]byte, size)

	if _, err := io.ReadFull(reader, data); err != nil {
		return err
	}

	if !domain.ValidPortfolioSample(data) {
		return domain.ErrInvalidPortfolioSample
	}

	_, err := file.Write(data)
	return err
}

func localEntryName(name string) (string, error) {
	if !filepath.IsLocal(name) {
		return "", invalidPackage("archive path %q is not local", name)
	}

	name = filepath.Clean(filepath.FromSlash(name))

	if name == "." || filepath.IsAbs(name) {
		return "", invalidPackage("archive path %q is invalid", name)
	}

	return name, nil
}

func ensureParents(root, name string) error {
	parent := filepath.Dir(name)

	if parent == "." {
		return nil
	}

	current := root

	for component := range strings.SplitSeq(parent, string(filepath.Separator)) {
		current = filepath.Join(current, component)

		if err := ensureDirectory(current); err != nil {
			return err
		}
	}

	return nil
}

func ensureDirectory(path string) error {
	info, err := os.Lstat(path)

	if errors.Is(err, os.ErrNotExist) {
		if err := os.Mkdir(path, 0o700); err != nil {
			return err
		}

		return nil
	}

	if err != nil {
		return err
	}

	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("%q is not a directory", path)
	}

	return nil
}

func invalidPackage(format string, values ...any) error {
	return fmt.Errorf("%w: %s", domain.ErrInvalidPortfolioPackage, fmt.Sprintf(format, values...))
}

func wrapIf(message string, err error) error {
	if err == nil {
		return nil
	}

	return fmt.Errorf("%s: %w", message, err)
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}

	return r.reader.Read(p)
}

var _ outbound.PortfolioFiles = (*Store)(nil)
