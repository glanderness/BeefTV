package webauth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

const SessionKeySize = 32

var (
	ErrSessionKeyRequired = errors.New("Web 会话加密密钥不能为空")
	ErrSessionKeyInvalid  = errors.New("Web 会话加密密钥必须为 32 字节（支持 raw/hex/base64）")
	ErrSecretFileInsecure = errors.New("密钥文件必须为普通文件且不能包含组/其他用户写权限")
)

// HashToken returns the SHA-256 hex digest of a bearer/cookie/state secret.
func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// ConstantTimeEqual compares two strings in constant time.
func ConstantTimeEqual(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// GenerateRandomToken produces a URL-safe random token with nBytes entropy.
func GenerateRandomToken(nBytes int) (string, error) {
	if nBytes < 16 {
		nBytes = 32
	}
	buf := make([]byte, nBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// LoadStrictSecretFile reads a secret file using open-then-fstat (no TOCTOU),
// verifying it is a regular file with no group/other write permissions.
func LoadStrictSecretFile(path string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return "", ErrSessionKeyRequired
	}
	file, err := os.Open(trimmed)
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", ErrSecretFileInsecure
	}
	if info.Mode().Perm()&0o077 != 0 {
		return "", ErrSecretFileInsecure
	}
	raw, err := io.ReadAll(io.LimitReader(file, 4096))
	if err != nil {
		return "", err
	}
	val := strings.TrimSpace(string(raw))
	if val == "" {
		return "", ErrSessionKeyRequired
	}
	return val, nil
}

// ParseSessionKey decodes a 32-byte key supplied as raw ASCII/bytes (32), hex (64),
// or standard/URL-safe base64 (with or without padding).
func ParseSessionKey(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, ErrSessionKeyRequired
	}
	if len(trimmed) == SessionKeySize {
		out := make([]byte, SessionKeySize)
		copy(out, trimmed)
		return out, nil
	}
	if len(trimmed) == SessionKeySize*2 {
		if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == SessionKeySize {
			return decoded, nil
		}
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding,
		base64.RawStdEncoding,
		base64.URLEncoding,
		base64.RawURLEncoding,
	} {
		if decoded, err := enc.DecodeString(trimmed); err == nil && len(decoded) == SessionKeySize {
			return decoded, nil
		}
	}
	return nil, ErrSessionKeyInvalid
}

func encryptWithAAD(key []byte, plaintext, aad string) (string, error) {
	if len(key) != SessionKeySize {
		return "", ErrSessionKeyInvalid
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(plaintext), []byte(aad))
	return base64.RawStdEncoding.EncodeToString(sealed), nil
}

func decryptWithAAD(key []byte, encoded, aad string) (string, error) {
	if len(key) != SessionKeySize {
		return "", ErrSessionKeyInvalid
	}
	raw, err := base64.RawStdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		return "", fmt.Errorf("密文格式无效: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return "", errors.New("密文长度不足")
	}
	nonce := raw[:gcm.NonceSize()]
	ciphertext := raw[gcm.NonceSize():]
	plaintext, err := gcm.Open(nil, nonce, ciphertext, []byte(aad))
	if err != nil {
		return "", err
	}
	return string(plaintext), nil
}

const internalTokenPrefix = "int1."

type internalTokenClaims struct {
	SessionID string `json:"sid"`
	UserID    string `json:"uid"`
	TeamID    string `json:"tid,omitempty"`
	ExpiresAt int64  `json:"exp"`
}

func deriveInternalHMACKey(sessionKey []byte) []byte {
	mac := hmac.New(sha256.New, sessionKey)
	_, _ = mac.Write([]byte("beeftv-web-internal-callback-v1"))
	return mac.Sum(nil)
}

func signInternalCallbackToken(sessionKey []byte, claims internalTokenClaims) (string, error) {
	if len(sessionKey) != SessionKeySize {
		return "", ErrSessionKeyInvalid
	}
	raw, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, deriveInternalHMACKey(sessionKey))
	_, _ = mac.Write([]byte(payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return internalTokenPrefix + payload + "." + sig, nil
}

func verifyInternalCallbackToken(sessionKey []byte, token string, now time.Time) (internalTokenClaims, error) {
	var zero internalTokenClaims
	if len(sessionKey) != SessionKeySize {
		return zero, ErrSessionKeyInvalid
	}
	trimmed := strings.TrimSpace(token)
	if !strings.HasPrefix(trimmed, internalTokenPrefix) {
		return zero, ErrSessionNotFound
	}
	rest := strings.TrimPrefix(trimmed, internalTokenPrefix)
	payload, sigStr, ok := strings.Cut(rest, ".")
	if !ok || payload == "" || sigStr == "" {
		return zero, ErrSessionNotFound
	}
	mac := hmac.New(sha256.New, deriveInternalHMACKey(sessionKey))
	_, _ = mac.Write([]byte(payload))
	wantSig := mac.Sum(nil)
	gotSig, err := base64.RawURLEncoding.DecodeString(sigStr)
	if err != nil || subtle.ConstantTimeCompare(wantSig, gotSig) != 1 {
		return zero, ErrSessionNotFound
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return zero, ErrSessionNotFound
	}
	var claims internalTokenClaims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return zero, ErrSessionNotFound
	}
	if strings.TrimSpace(claims.SessionID) == "" || strings.TrimSpace(claims.UserID) == "" || claims.ExpiresAt <= now.Unix() {
		return zero, ErrSessionNotFound
	}
	return claims, nil
}
