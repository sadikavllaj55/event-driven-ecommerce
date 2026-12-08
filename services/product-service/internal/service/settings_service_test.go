package service

import (
	"context"
	"testing"

	"product-service/internal/domain"
	"product-service/internal/repository"
)

type settingsRepositoryStub struct {
	repository.ProductRepository
	values map[string]string
}

func (s settingsRepositoryStub) GetSetting(_ context.Context, key string) (string, error) {
	value, ok := s.values[key]
	if !ok {
		return "", domain.ErrSettingNotFound
	}
	return value, nil
}

func TestPublicSettingsIncludesPromptRolloutFlag(t *testing.T) {
	settings := NewSettingsService(settingsRepositoryStub{values: map[string]string{
		domain.SettingMaxImagesPerProduct:           "9",
		domain.SettingAssistantPromptRolloutEnabled: "true",
	}}).PublicSettings(context.Background())

	if got := settings[domain.SettingMaxImagesPerProduct]; got != 9 {
		t.Fatalf("max images = %v, want 9", got)
	}
	if got := settings[domain.SettingAssistantPromptRolloutEnabled]; got != true {
		t.Fatalf("prompt rollout flag = %v, want true", got)
	}

	defaults := NewSettingsService(settingsRepositoryStub{values: map[string]string{
		domain.SettingAssistantPromptRolloutEnabled: "invalid",
	}}).PublicSettings(context.Background())
	if got := defaults[domain.SettingAssistantPromptRolloutEnabled]; got != false {
		t.Fatalf("invalid prompt rollout flag = %v, want false", got)
	}
}
