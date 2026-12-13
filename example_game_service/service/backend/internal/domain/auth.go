package domain

import (
	"crypto/ed25519"
	"errors"
	"time"
)

var (
	ErrInvalidCredentials  = errors.New("domain: invalid credentials")
	ErrInvalidAccessToken  = errors.New("domain: invalid access token")
	ErrInvalidRefreshToken = errors.New("domain: invalid refresh token")
	ErrInvalidPasswordHash = errors.New("domain: invalid password hash")
	ErrSessionNotFound     = errors.New("domain: session not found")
	ErrSessionExpired      = errors.New("domain: session expired")
	ErrSessionRevoked      = errors.New("domain: session revoked")
	ErrSessionConflict     = errors.New("domain: session conflict")
)

type TokenHash [32]byte

type AccessKey struct {
	PrivateKey ed25519.PrivateKey
	PublicKey  ed25519.PublicKey
}

type Principal struct {
	UserID UserID
}

type Session struct {
	User             User
	AccessToken      string
	RefreshToken     string
	AccessExpiresAt  time.Time
	RefreshExpiresAt time.Time
	AccessTokenTTL   time.Duration
	RefreshTokenTTL  time.Duration
}
