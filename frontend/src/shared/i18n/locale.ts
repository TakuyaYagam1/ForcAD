export const LANGUAGES = ["en"] as const;

export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_STORAGE_KEY = "forcad-language";

export const DEFAULT_LANGUAGE: Language = "en";

export function resolveLanguage(_value?: unknown): Language {
  void _value;
  return DEFAULT_LANGUAGE;
}

export function readLanguage(): Language {
  return DEFAULT_LANGUAGE;
}
