package generation

import (
	"context"
	"testing"
)

func TestNewMediaProtocolClientManagedDeliveryIsolation(t *testing.T) {
	cfg := Config{BaseURL: "https://beeftv.cn/v1", APIKey: "sk-test"}

	// Web Edition hosted mode with official BeefTV auth enables managed delivery.
	webCtx := WithRuntime(context.Background(), Runtime{RequireManagedMediaDelivery: true})
	if c := managedMediaClient(webCtx, cfg); !c.RequireManagedDelivery {
		t.Fatal("expected managedMediaClient in hosted mode to set RequireManagedDelivery=true")
	}

	// Custom/BYOK third-party gateway must NEVER receive BeefTV managed delivery headers.
	if c := customMediaProtocolClient(webCtx, cfg); c.RequireManagedDelivery {
		t.Fatal("customMediaProtocolClient must keep RequireManagedDelivery=false")
	}

	// Desktop/local mode keeps RequireManagedDelivery=false.
	localCtx := WithRuntime(context.Background(), Runtime{RequireManagedMediaDelivery: false})
	if c := managedMediaClient(localCtx, cfg); c.RequireManagedDelivery {
		t.Fatal("desktop/local mode must keep RequireManagedDelivery=false")
	}
}
