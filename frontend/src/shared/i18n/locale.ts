export const LANGUAGES = ["ru", "en"] as const;

export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_STORAGE_KEY = "forcad-language";

export const DEFAULT_LANGUAGE: Language = "en";

export function resolveLanguage(value: unknown): Language {
  return value === "ru" ? "ru" : DEFAULT_LANGUAGE;
}

export function readLanguage(): Language {
  try {
    return resolveLanguage(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return DEFAULT_LANGUAGE;
  }
}
