package platform

import "testing"

func TestRuntimePolicyDefaultsAndSelfUseModeValidate(t *testing.T) {
	t.Setenv("CANVAS_WORKER_CONCURRENCY", "")
	if err := validateRuntimePolicy(DefaultRuntimePolicy()); err != nil {
		t.Fatalf("default runtime policy error = %v", err)
	}
	selfUse := SelfUseRuntimePolicy()
	if err := validateRuntimePolicy(selfUse); err != nil {
		t.Fatalf("self-use runtime policy error = %v", err)
	}
	if selfUse.Task.WorkerConcurrency != selfUseWorkerConcurrency || selfUse.Task.ActiveTaskLimit != maxRuntimeConcurrency || selfUse.Resource.ResourceUploadMB != 2048 || selfUse.Resource.GeneratedFileMB != 2048 || selfUse.Request.SystemRelayResponseMB != 999 {
		t.Fatalf("self-use policy = worker %d, activeLimit %d, upload %d, generated %d, relay %d", selfUse.Task.WorkerConcurrency, selfUse.Task.ActiveTaskLimit, selfUse.Resource.ResourceUploadMB, selfUse.Resource.GeneratedFileMB, selfUse.Request.SystemRelayResponseMB)
	}
	t.Setenv("CANVAS_WORKER_CONCURRENCY", "40")
	if overridden := SelfUseRuntimePolicy(); overridden.Task.WorkerConcurrency != 40 {
		t.Fatalf("overridden self-use worker concurrency = %d, want 40", overridden.Task.WorkerConcurrency)
	}
}

func TestRuntimePolicyRejectsSingleFileAboveAccountCapacity(t *testing.T) {
	policy := DefaultRuntimePolicy()
	policy.Resource.StoredFileGB = 1
	policy.Resource.ResourceUploadMB = 999
	if err := validateRuntimePolicy(policy); err != nil {
		t.Fatalf("999MB should fit in 1GB: %v", err)
	}
	policy.Resource.StoredFileGB = 0
	if err := validateRuntimePolicy(policy); err == nil {
		t.Fatal("zero account capacity should be rejected")
	}
}
