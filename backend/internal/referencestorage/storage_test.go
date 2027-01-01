package referencestorage

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigEncryptedAndSecretRetained(t *testing.T) {
	dir := t.TempDir()
	config := Config{AccessKeyID: "fixture-access", SecretAccessKey: "fixture-private-secret", Region: "auto"}
	public, err := Save(dir, config)
	if err != nil {
		t.Fatal(err)
	}
	if !public.HasSecret {
		t.Fatal("secret state absent")
	}
	body, err := os.ReadFile(filepath.Join(dir, "reference-storage.json"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(body, []byte(config.SecretAccessKey)) || bytes.Contains(body, []byte(config.AccessKeyID)) {
		t.Fatal("plaintext credentials written")
	}
	config.SecretAccessKey = ""
	if _, err = Save(dir, config); err != nil {
		t.Fatal(err)
	}
	restored, err := Load(dir)
	if err != nil || restored.SecretAccessKey != "fixture-private-secret" {
		t.Fatal("restart/blank field lost secret")
	}
	config.AccessKeyID = "different-access"
	if _, err = Save(dir, config); err == nil {
		t.Fatal("disabled config accepted mismatched credentials")
	}
	restored, err = Load(dir)
	if err != nil || restored.AccessKeyID != "fixture-access" {
		t.Fatal("rejected edit changed saved credentials")
	}
}

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestUploadSignsPUTAndRequiresAnonymousReadableMedia(t *testing.T) {
	path := filepath.Join(t.TempDir(), "media")
	content := []byte("same-prefix-correct-media")
	if err := os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	config := Config{Enabled: true, Endpoint: "https://s3.example.com", Bucket: "fixture", Region: "auto", AccessKeyID: "access", SecretAccessKey: "secret", PublicBaseURL: "https://cdn.example.com"}
	for _, mode := range []string{"success", "private", "wrong-file"} {
		t.Run(mode, func(t *testing.T) {
			calls := 0
			client := &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				status := http.StatusOK
				body := content
				if calls == 1 {
					if r.Method != http.MethodPut || !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=access/") {
						t.Fatal("unsigned upload")
					}
					value, _ := io.ReadAll(r.Body)
					if !bytes.Equal(value, content) {
						t.Fatal("wrong upload bytes")
					}
				} else {
					if r.Method != http.MethodGet || r.Header.Get("Authorization") != "" || r.Header.Get("Range") != "bytes=0-511" {
						t.Fatal("public check used credentials or wrong method")
					}
					if mode == "private" {
						status = 403
					}
					if mode == "wrong-file" {
						body = []byte("same-prefix-incorrect-media")
					}
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(body)), Header: make(http.Header), Request: r}, nil
			})}
			link, err := upload(context.Background(), config, path, client)
			if mode == "success" {
				if err != nil || !strings.HasPrefix(link, config.PublicBaseURL+"/beeftv/references/") {
					t.Fatalf("upload %q %v", link, err)
				}
			} else if err == nil {
				t.Fatal("accepted unreadable/wrong media")
			}
			if value, _ := os.ReadFile(path); !bytes.Equal(value, content) {
				t.Fatal("source modified")
			}
		})
	}
}

func TestConfigRefusesPrivateURLs(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	for _, address := range []string{"http://cdn.example.com", "http://127.0.0.1:9000", "https://127.0.0.1", "https://10.0.0.1", "https://user:secret@example.com", "https://example.com?token=secret"} {
		config := Config{Endpoint: address, PublicBaseURL: address, Bucket: "fixture", Region: "auto", AccessKeyID: "access", SecretAccessKey: "secret"}
		if err := config.Validate(); err == nil {
			t.Fatalf("accepted unsafe storage URL %s", address)
		}
	}
}

func TestConfigAllowsLocalHTTPWhenPrivateUpstreamsEnabled(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	for _, address := range []string{"http://127.0.0.1:9000", "http://10.0.0.1", "http://172.16.0.2:9000", "http://192.168.1.10:9000", "http://100.64.0.1:9000", "http://[::1]:9000", "https://10.0.0.1"} {
		config := Config{Endpoint: address, PublicBaseURL: address, Bucket: "fixture", Region: "auto", AccessKeyID: "access", SecretAccessKey: "secret"}
		if err := config.Validate(); err != nil {
			t.Fatalf("rejected local storage URL %s: %v", address, err)
		}
	}
	for _, address := range []string{"http://1.1.1.1", "http://169.254.169.254", "http://user:secret@10.0.0.1", "http://10.0.0.1?token=secret", "http://198.18.0.1:9000"} {
		config := Config{Endpoint: address, PublicBaseURL: address, Bucket: "fixture", Region: "auto", AccessKeyID: "access", SecretAccessKey: "secret"}
		if err := config.Validate(); err == nil {
			t.Fatalf("accepted unsafe storage URL %s", address)
		}
	}
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	config := Config{Endpoint: "http://127.0.0.1:9000", PublicBaseURL: "http://127.0.0.1:9000", Bucket: "fixture", Region: "auto", AccessKeyID: "access", SecretAccessKey: "secret"}
	if err := config.Validate(); err == nil {
		t.Fatal("strict mode accepted allowlisted loopback HTTP")
	}
}

func TestObjectEndpointURLHandlesVirtualHostedAndPathStyleProviders(t *testing.T) {
	cases := []struct {
		name     string
		endpoint string
		bucket   string
		want     string
	}{
		{
			name:     "standard path style S3/R2",
			endpoint: "https://s3.example.com",
			bucket:   "fixture",
			want:     "https://s3.example.com/fixture/beeftv/references/abc",
		},
		{
			name:     "tencent cos service endpoint promotes to virtual-hosted bucket domain",
			endpoint: "https://cos.ap-guangzhou.myqcloud.com",
			bucket:   "media-1250000000",
			want:     "https://media-1250000000.cos.ap-guangzhou.myqcloud.com/beeftv/references/abc",
		},
		{
			name:     "tencent cos bucket domain avoids duplicate bucket path segment",
			endpoint: "https://media-1250000000.cos.ap-guangzhou.myqcloud.com",
			bucket:   "media-1250000000",
			want:     "https://media-1250000000.cos.ap-guangzhou.myqcloud.com/beeftv/references/abc",
		},
		{
			name:     "alibaba oss service endpoint promotes to virtual-hosted bucket domain",
			endpoint: "https://oss-cn-hangzhou.aliyuncs.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.oss-cn-hangzhou.aliyuncs.com/beeftv/references/abc",
		},
		{
			name:     "volcengine tos service endpoint promotes to virtual-hosted bucket domain",
			endpoint: "https://tos-s3-cn-beijing.volces.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.tos-s3-cn-beijing.volces.com/beeftv/references/abc",
		},
		{
			name:     "volcengine tos bucket domain avoids duplicate bucket path segment",
			endpoint: "https://beeftv-media.tos-s3-cn-beijing.volces.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.tos-s3-cn-beijing.volces.com/beeftv/references/abc",
		},
		{
			name:     "byteplus tos service endpoint promotes to virtual-hosted bucket domain",
			endpoint: "https://tos-s3-ap-southeast-1.bytepluses.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.tos-s3-ap-southeast-1.bytepluses.com/beeftv/references/abc",
		},
		{
			name:     "huawei obs service endpoint promotes to virtual-hosted bucket domain",
			endpoint: "https://obs.cn-north-4.myhuaweicloud.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.obs.cn-north-4.myhuaweicloud.com/beeftv/references/abc",
		},
		{
			name:     "qiniu kodo service endpoint keeps path-style",
			endpoint: "https://s3.cn-east-1.qiniucs.com",
			bucket:   "beeftv-media",
			want:     "https://s3.cn-east-1.qiniucs.com/beeftv-media/beeftv/references/abc",
		},
		{
			name:     "qiniu kodo bucket domain avoids duplicate bucket path segment",
			endpoint: "https://beeftv-media.s3.cn-east-1.qiniucs.com",
			bucket:   "beeftv-media",
			want:     "https://beeftv-media.s3.cn-east-1.qiniucs.com/beeftv/references/abc",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := objectEndpointURL(Config{Endpoint: tc.endpoint, Bucket: tc.bucket}, "beeftv/references/abc")
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSaveRecoversFromUndecryptableConfigWhenDisabledOrSecretProvided(t *testing.T) {
	dir := t.TempDir()
	if _, err := Save(dir, Config{
		Enabled:         true,
		Endpoint:        "https://1.1.1.1",
		Bucket:          "fixture",
		Region:          "auto",
		AccessKeyID:     "access-1",
		SecretAccessKey: "secret-1",
		PublicBaseURL:   "https://1.1.1.1",
	}); err != nil {
		t.Fatal(err)
	}
	// Simulate a .settings-key reset or corrupted ciphertext.
	if err := os.Remove(filepath.Join(dir, ".settings-key")); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("expected Load to fail after key removal")
	}
	if _, err := Save(dir, Config{
		Enabled:       true,
		Endpoint:      "https://1.1.1.1",
		Bucket:        "fixture",
		Region:        "auto",
		AccessKeyID:   "access-1",
		PublicBaseURL: "https://1.1.1.1",
	}); err == nil || !strings.Contains(err.Error(), "重新填写 Secret Key") {
		t.Fatalf("expected actionable secret key error, got: %v", err)
	}
	if _, err := Save(dir, Config{Enabled: false}); err != nil {
		t.Fatalf("expected disabling storage to recover unreadable config, got: %v", err)
	}
	restored, err := Load(dir)
	if err != nil || restored.Enabled {
		t.Fatalf("expected readable disabled config after recovery, got %+v, err=%v", restored, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "reference-storage.json")); !os.IsNotExist(err) {
		t.Fatalf("expected blank disabled recovery save to remove reference-storage.json, got %v", err)
	}
	// Simulate another key reset and recover by supplying a new SecretAccessKey while Enabled.
	if _, err := Save(dir, Config{
		Enabled:         true,
		Endpoint:        "https://1.1.1.1",
		Bucket:          "fixture",
		Region:          "auto",
		AccessKeyID:     "access-1",
		SecretAccessKey: "secret-1",
		PublicBaseURL:   "https://1.1.1.1",
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, ".settings-key")); err != nil {
		t.Fatal(err)
	}
	if _, err := Save(dir, Config{
		Enabled:         true,
		Endpoint:        "https://1.1.1.1",
		Bucket:          "fixture",
		Region:          "auto",
		AccessKeyID:     "access-2",
		SecretAccessKey: "secret-2",
		PublicBaseURL:   "https://1.1.1.1",
	}); err != nil {
		t.Fatalf("expected saving new secret to recover unreadable config, got: %v", err)
	}
	restored, err = Load(dir)
	if err != nil || !restored.Enabled || restored.SecretAccessKey != "secret-2" {
		t.Fatalf("expected readable enabled config with new secret, got %+v, err=%v", restored, err)
	}
}

func TestUploadRejectionParsesAllowlistedS3CodesWithoutLeakingXML(t *testing.T) {
	cases := []struct {
		name           string
		status         int
		xmlBody        string
		wantContain    string
		wantNotContain string
	}{
		{
			name:           "AccessDenied gives COS permission hint",
			status:         403,
			xmlBody:        `<Error><Code>AccessDenied</Code><Message>secret-bucket-policy-detail</Message></Error>`,
			wantContain:    "AccessDenied",
			wantNotContain: "secret-bucket-policy-detail",
		},
		{
			name:           "SignatureDoesNotMatch gives key/region hint",
			status:         403,
			xmlBody:        `<Error><Code>SignatureDoesNotMatch</Code><StringToSign>SECRET_SIGN</StringToSign></Error>`,
			wantContain:    "SignatureDoesNotMatch",
			wantNotContain: "SECRET_SIGN",
		},
		{
			name:           "InvalidAccessKeyId gives SecretId hint",
			status:         403,
			xmlBody:        `<Error><Code>InvalidAccessKeyId</Code><AWSAccessKeyId>AKIA_PRIVATE_KEY</AWSAccessKeyId></Error>`,
			wantContain:    "SecretId",
			wantNotContain: "AKIA_PRIVATE_KEY",
		},
		{
			name:           "NoSuchBucket gives APPID hint",
			status:         404,
			xmlBody:        `<Error><Code>NoSuchBucket</Code><BucketName>private-bucket</BucketName></Error>`,
			wantContain:    "-APPID",
			wantNotContain: "private-bucket",
		},
		{
			name:           "InvalidBucketName gives APPID hint",
			status:         400,
			xmlBody:        `<Error><Code>InvalidBucketName</Code><BucketName>bad-bucket</BucketName></Error>`,
			wantContain:    "InvalidBucketName",
			wantNotContain: "bad-bucket",
		},
		{
			name:           "RequestTimeTooSkewed gives clock hint",
			status:         403,
			xmlBody:        `<Error><Code>RequestTimeTooSkewed</Code><RequestId>secret-req</RequestId></Error>`,
			wantContain:    "系统时间",
			wantNotContain: "secret-req",
		},
		{
			name:           "AuthorizationHeaderMalformed gives endpoint/region hint",
			status:         400,
			xmlBody:        `<Error><Code>AuthorizationHeaderMalformed</Code><Region>private-region</Region></Error>`,
			wantContain:    "AuthorizationHeaderMalformed",
			wantNotContain: "private-region",
		},
		{
			name:           "PermanentRedirect gives endpoint/region hint",
			status:         301,
			xmlBody:        `<Error><Code>PermanentRedirect</Code><Endpoint>https://private.cos.test</Endpoint></Error>`,
			wantContain:    "PermanentRedirect",
			wantNotContain: "private.cos.test",
		},
		{
			name:           "Unknown XML code falls back cleanly on 403",
			status:         403,
			xmlBody:        `<Error><Code>InternalVendorCode</Code><Message>raw-internal</Message></Error>`,
			wantContain:    "HTTP 403",
			wantNotContain: "InternalVendorCode",
		},
		{
			name:           "Unknown 500 falls back cleanly without leaking body",
			status:         500,
			xmlBody:        `<Error><Code>InternalError</Code><Message>https://secret.cos/?X-Amz-Signature=PRIV</Message></Error>`,
			wantContain:    "HTTP 500",
			wantNotContain: "PRIV",
		},
		{
			name:           "InvalidPathAccess guides standard S3 endpoint",
			status:         400,
			xmlBody:        `<Error><Code>InvalidPathAccess</Code><Message>secret-tos-msg</Message></Error>`,
			wantContain:    "tos-s3-",
			wantNotContain: "secret-tos-msg",
		},
		{
			name:           "SecondLevelDomainForbidden guides standard S3 endpoint",
			status:         403,
			xmlBody:        `<Error><Code>SecondLevelDomainForbidden</Code><Message>raw-oss-msg</Message></Error>`,
			wantContain:    "SecondLevelDomainForbidden",
			wantNotContain: "raw-oss-msg",
		},
		{
			name:           "NotSupportAnonymous gives bound public domain hint",
			status:         400,
			xmlBody:        `<Error><Code>NotSupportAnonymous</Code><Message>raw-qiniu-msg</Message></Error>`,
			wantContain:    "NotSupportAnonymous",
			wantNotContain: "raw-qiniu-msg",
		},
		{
			name:           "JSON error body parses allowlisted code without leaking message",
			status:         404,
			xmlBody:        `{"Code":"NoSuchBucket","Message":"secret-json-detail"}`,
			wantContain:    "NoSuchBucket",
			wantNotContain: "secret-json-detail",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := uploadRejectionError(tc.status, strings.NewReader(tc.xmlBody))
			if err == nil {
				t.Fatal("expected error")
			}
			msg := err.Error()
			if !strings.Contains(msg, tc.wantContain) {
				t.Fatalf("error %q missing %q", msg, tc.wantContain)
			}
			if tc.wantNotContain != "" && strings.Contains(msg, tc.wantNotContain) {
				t.Fatalf("error %q leaked %q", msg, tc.wantNotContain)
			}
		})
	}
}

func TestClearRemovesEncryptedFileAndIsIdempotent(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "reference-storage.json")
	saved, err := Save(dir, Config{
		Enabled:         false,
		Endpoint:        "https://s3.example.com",
		Bucket:          "fixture-bucket",
		Region:          "ap-guangzhou",
		AccessKeyID:     "fixture-access",
		SecretAccessKey: "fixture-secret",
		PublicBaseURL:   "https://cdn.example.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !saved.HasSecret || saved.Enabled {
		t.Fatalf("unexpected saved config: %+v", saved)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("expected encrypted file on disk: %v", err)
	}
	cleared, err := Clear(dir)
	if err != nil {
		t.Fatalf("Clear failed: %v", err)
	}
	if cleared.Enabled || cleared.HasSecret || cleared.Region != "auto" || cleared.Endpoint != "" || cleared.Bucket != "" || cleared.AccessKeyID != "" || cleared.PublicBaseURL != "" {
		t.Fatalf("unexpected cleared config: %+v", cleared)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected reference-storage.json removed, got %v", err)
	}
	loaded, err := Load(dir)
	if err != nil || loaded.Enabled || loaded.SecretAccessKey != "" || loaded.Region != "auto" {
		t.Fatalf("unexpected loaded config after Clear: %+v, err=%v", loaded, err)
	}
	// Idempotent second clear.
	if _, err := Clear(dir); err != nil {
		t.Fatalf("second Clear should succeed: %v", err)
	}
}

func TestClearRemovesCorruptedConfigFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "reference-storage.json")
	if err := os.WriteFile(path, []byte("{corrupted"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("expected Load to fail on corrupted file")
	}
	if _, err := Clear(dir); err != nil {
		t.Fatalf("Clear failed on corrupted file: %v", err)
	}
	loaded, err := Load(dir)
	if err != nil || loaded.Enabled || loaded.Region != "auto" {
		t.Fatalf("expected default config after clearing corrupted file, got %+v, err=%v", loaded, err)
	}
}

func TestSaveAllBlankDisabledClearsCredentials(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "reference-storage.json")
	if _, err := Save(dir, Config{
		Endpoint:        "https://s3.example.com",
		Bucket:          "fixture-bucket",
		Region:          "auto",
		AccessKeyID:     "fixture-access",
		SecretAccessKey: "fixture-secret",
		PublicBaseURL:   "https://cdn.example.com",
	}); err != nil {
		t.Fatal(err)
	}
	cleared, err := Save(dir, Config{Enabled: false, Region: "auto"})
	if err != nil {
		t.Fatalf("Save blank disabled config failed: %v", err)
	}
	if cleared.HasSecret || cleared.Enabled {
		t.Fatalf("expected cleared credentials, got %+v", cleared)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected reference-storage.json removed after blank disabled save, got %v", err)
	}
}

func TestSigningRegionInfersCommonProvidersWhenAuto(t *testing.T) {
	cases := []struct {
		name     string
		endpoint string
		bucket   string
		region   string
		want     string
	}{
		{"explicit region preserved", "https://tos-s3-cn-beijing.volces.com", "b", "cn-shanghai", "cn-shanghai"},
		{"volcengine tos", "https://tos-s3-cn-beijing.volces.com", "b", "auto", "cn-beijing"},
		{"volcengine tos ivolces", "https://tos-s3-cn-guangzhou.ivolces.com", "b", "auto", "cn-guangzhou"},
		{"volcengine tos bucket prefix", "https://my-bucket.tos-s3-cn-beijing.volces.com", "my-bucket", "auto", "cn-beijing"},
		{"byteplus tos", "https://tos-s3-ap-southeast-1.bytepluses.com", "b", "auto", "ap-southeast-1"},
		{"qiniu dot host", "https://s3.cn-east-1.qiniucs.com", "b", "auto", "cn-east-1"},
		{"qiniu dash host", "https://s3-cn-south-1.qiniucs.com", "b", "auto", "cn-south-1"},
		{"tencent cos", "https://cos.ap-guangzhou.myqcloud.com", "b-1250000000", "auto", "ap-guangzhou"},
		{"alibaba oss", "https://oss-cn-hangzhou.aliyuncs.com", "b", "auto", "cn-hangzhou"},
		{"alibaba oss internal", "https://oss-cn-beijing-internal.aliyuncs.com", "b", "auto", "cn-beijing"},
		{"huawei obs", "https://obs.cn-north-4.myhuaweicloud.com", "b", "auto", "cn-north-4"},
		{"r2 stays auto", "https://acct.r2.cloudflarestorage.com", "b", "auto", "auto"},
		{"generic stays auto", "https://s3.example.com", "b", "", "auto"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := signingRegion(Config{Endpoint: tc.endpoint, Bucket: tc.bucket, Region: tc.region})
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestConfigRejectsNativeVolcengineTOSEndpointButAllowsPublicDomain(t *testing.T) {
	bad := Config{
		Enabled:         true,
		Endpoint:        "https://tos-cn-beijing.volces.com",
		Bucket:          "beeftv-media",
		Region:          "auto",
		AccessKeyID:     "access",
		SecretAccessKey: "secret",
		PublicBaseURL:   "https://beeftv-media.tos-cn-beijing.volces.com",
	}
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "tos-s3-") {
		t.Fatalf("expected tos-s3- guidance error, got %v", err)
	}
	badBucketPrefixed := bad
	badBucketPrefixed.Endpoint = "https://beeftv-media.tos-cn-beijing.volces.com"
	if err := badBucketPrefixed.Validate(); err == nil || !strings.Contains(err.Error(), "tos-s3-") {
		t.Fatalf("expected tos-s3- guidance error for bucket-prefixed native host, got %v", err)
	}
	good := bad
	good.Endpoint = "https://tos-s3-cn-beijing.volces.com"
	if err := good.Validate(); err != nil {
		t.Fatalf("expected valid TOS S3 endpoint + native public domain to pass, got %v", err)
	}
	goodBucketPrefixed := bad
	goodBucketPrefixed.Bucket = "tos-assets"
	goodBucketPrefixed.Endpoint = "https://tos-assets.tos-s3-cn-beijing.volces.com"
	if err := goodBucketPrefixed.Validate(); err != nil {
		t.Fatalf("expected bucket starting with tos- on tos-s3- host to pass, got %v", err)
	}
}

func TestUploadAndCheckSignWithInferredRegionAndParseNotSupportAnonymous(t *testing.T) {
	cases := []struct {
		name           string
		endpoint       string
		wantHost       string
		wantPathPrefix string
		wantRegion     string
	}{
		{
			name:           "volcengine tos uses virtual-hosted and inferred region",
			endpoint:       "https://tos-s3-cn-beijing.volces.com",
			wantHost:       "beeftv-media.tos-s3-cn-beijing.volces.com",
			wantPathPrefix: "/beeftv/references/",
			wantRegion:     "/cn-beijing/s3/aws4_request",
		},
		{
			name:           "qiniu kodo uses path-style and inferred region",
			endpoint:       "https://s3.cn-east-1.qiniucs.com",
			wantHost:       "s3.cn-east-1.qiniucs.com",
			wantPathPrefix: "/beeftv-media/beeftv/references/",
			wantRegion:     "/cn-east-1/s3/aws4_request",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var uploaded []byte
			config := Config{
				Enabled:         true,
				Endpoint:        tc.endpoint,
				Bucket:          "beeftv-media",
				Region:          "auto",
				AccessKeyID:     "access",
				SecretAccessKey: "secret",
				PublicBaseURL:   "https://cdn.example.com",
			}
			client := &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
				switch r.Method {
				case http.MethodPut:
					if r.URL.Host != tc.wantHost || !strings.HasPrefix(r.URL.Path, tc.wantPathPrefix) {
						t.Fatalf("PUT target mismatch: host=%q path=%q", r.URL.Host, r.URL.Path)
					}
					if !strings.Contains(r.Header.Get("Authorization"), tc.wantRegion) {
						t.Fatalf("PUT signing region mismatch: %q", r.Header.Get("Authorization"))
					}
					uploaded, _ = io.ReadAll(r.Body)
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header), Request: r}, nil
				case http.MethodGet:
					return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(uploaded)), Header: make(http.Header), Request: r}, nil
				case http.MethodDelete:
					if r.URL.Host != tc.wantHost || !strings.HasPrefix(r.URL.Path, tc.wantPathPrefix) {
						t.Fatalf("DELETE target mismatch: host=%q path=%q", r.URL.Host, r.URL.Path)
					}
					if !strings.Contains(r.Header.Get("Authorization"), tc.wantRegion) {
						t.Fatalf("DELETE signing region mismatch: %q", r.Header.Get("Authorization"))
					}
					return &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header), Request: r}, nil
				default:
					t.Fatalf("unexpected method %s", r.Method)
					return nil, nil
				}
			})}
			if err := check(context.Background(), config, t.TempDir(), client); err != nil {
				t.Fatalf("check failed: %v", err)
			}
		})
	}

	t.Run("public probe NotSupportAnonymous gives qiniu bound-domain error", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "img.png")
		if err := os.WriteFile(path, []byte("png-probe-content"), 0600); err != nil {
			t.Fatal(err)
		}
		config := Config{
			Enabled:         true,
			Endpoint:        "https://s3.cn-east-1.qiniucs.com",
			Bucket:          "beeftv-media",
			Region:          "auto",
			AccessKeyID:     "access",
			SecretAccessKey: "secret",
			PublicBaseURL:   "https://s3.cn-east-1.qiniucs.com/beeftv-media",
		}
		calls := 0
		client := &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
			calls++
			if calls == 1 {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header), Request: r}, nil
			}
			return &http.Response{
				StatusCode: 400,
				Body:       io.NopCloser(strings.NewReader(`<Error><Code>NotSupportAnonymous</Code><Message>request must have signature info</Message></Error>`)),
				Header:     make(http.Header),
				Request:    r,
			}, nil
		})}
		_, err := upload(context.Background(), config, path, client)
		if err == nil || !strings.Contains(err.Error(), "NotSupportAnonymous") || !strings.Contains(err.Error(), "七牛云") {
			t.Fatalf("expected actionable NotSupportAnonymous error, got %v", err)
		}
	})
}
