package install

func Helper(s *Service) error {
	_, err := s.client.ScriptTag.Update(s.ctx, s.tag)
	return err
}
