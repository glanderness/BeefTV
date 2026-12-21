package app

func (s *Service) CreateRunCanvas(userID, id string, req CreationRequest) (map[string]any, error) {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	return s.creationDomain().CreateCanvas(userID, id, toCreationCommand(req))
}

func (s *Service) CommitCreationCanvas(userID, id string, req CreationRequest) (map[string]any, error) {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	return s.creationDomain().CommitCanvas(userID, id, toCreationCommand(req))
}
