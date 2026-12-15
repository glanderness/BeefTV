package model

import "time"

// WebSchemaMigration tracks schema migrations applied to the lightweight ProfileWeb runtime DB.
type WebSchemaMigration struct {
	Version   int64     `gorm:"primaryKey;autoIncrement:false"`
	Name      string    `gorm:"not null;default:''"`
	AppliedAt time.Time `gorm:"not null"`
}

func (WebSchemaMigration) TableName() string { return "web_schema_migrations" }

// WebAuthSession persists an authenticated BeefTV Web Edition user session with an encrypted access token.
type WebAuthSession struct {
	SessionID            string     `gorm:"primaryKey;size:128"`
	UserID               string     `gorm:"size:64;not null;index"`
	BeefTVUserID         int        `gorm:"not null;index"`
	Username             string     `gorm:"size:128;not null;default:''"`
	DisplayName          string     `gorm:"size:255;not null;default:''"`
	AccountEmail         string     `gorm:"size:255;not null;default:''"`
	AccessTokenEnc       string     `gorm:"type:text;not null"`
	BeefTVTokenID        int        `gorm:"not null;default:0"`
	PlanCode             string     `gorm:"size:64;not null;default:''"`
	PlanName             string     `gorm:"size:128;not null;default:''"`
	PlanStatus           string     `gorm:"size:64;not null;default:''"`
	WebAccessEnabled     bool       `gorm:"not null;default:false"`
	MonthlyExportMinutes float64    `gorm:"not null;default:0"`
	ActiveTeamID         string     `gorm:"size:128;not null;default:''"`
	SpacesJSON           string     `gorm:"type:text;not null;default:'[]'"`
	MembershipCheckedAt  time.Time  `gorm:"not null"`
	ExpiresAt            time.Time  `gorm:"not null;index"`
	RevokedAt            *time.Time `gorm:"index"`
	CreatedAt            time.Time  `gorm:"not null"`
	UpdatedAt            time.Time  `gorm:"not null"`
}

func (WebAuthSession) TableName() string { return "web_auth_sessions" }

// WebOAuthState stores single-use PKCE verifier & return target across the OAuth redirect roundtrip.
type WebOAuthState struct {
	StateHash       string     `gorm:"primaryKey;size:128"`
	CodeVerifierEnc string     `gorm:"type:text;not null"`
	ReturnTo        string     `gorm:"type:text;not null;default:''"`
	ExpiresAt       time.Time  `gorm:"not null;index"`
	ConsumedAt      *time.Time `gorm:""`
	CreatedAt       time.Time  `gorm:"not null"`
}

func (WebOAuthState) TableName() string { return "web_oauth_states" }

// AssistantTaskWait stores multi-tenant task wait subscriptions in Postgres for ProfileWeb.
type AssistantTaskWait struct {
	ID                   string    `gorm:"primaryKey;size:128"`
	TenantKey            string    `gorm:"size:256;not null;index"`
	UserID               string    `gorm:"size:64;not null;index"`
	TeamID               string    `gorm:"size:128;not null;default:''"`
	CanvasID             string    `gorm:"size:128;not null;index"`
	SessionID            string    `gorm:"size:128;not null;index"`
	DurableTaskID        string    `gorm:"size:128;not null"`
	Signal               string    `gorm:"size:128;not null;default:''"`
	TaskIDsJSON          string    `gorm:"type:text;not null;default:'[]'"`
	DeliveredTaskIDsJSON string    `gorm:"type:text;not null;default:'[]'"`
	CreatedAt            time.Time `gorm:"not null"`
	UpdatedAt            time.Time `gorm:"not null"`
}

func (AssistantTaskWait) TableName() string { return "assistant_task_waits" }
