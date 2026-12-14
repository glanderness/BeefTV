package depthcapture

import "fmt"

func ChooseDevice(goos, goarch string) (DeviceChoice, error) {
	if goos == "darwin" && goarch == "arm64" {
		return DeviceChoice{Variant: "mps", Device: "mps"}, nil
	}
	if goos == "windows" && goarch == "amd64" {
		return DeviceChoice{Variant: "directml", Device: "directml"}, nil
	}
	return DeviceChoice{}, fmt.Errorf("深度处理暂不支持 %s/%s", goos, goarch)
}
