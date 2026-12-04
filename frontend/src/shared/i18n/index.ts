import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { adminEn } from "./admin.ts";
import { commonEn } from "./common.ts";
import { publicEn } from "./public.ts";
import { shellEn } from "./shell.ts";
import {
  LANGUAGES,
  LANGUAGE_STORAGE_KEY,
  DEFAULT_LANGUAGE,
  readLanguage,
  resolveLanguage,
  type Language,
} from "./locale.ts";

export const resources = {
  en: {
    common: commonEn,
    public: publicEn,
    admin: adminEn,
    shell: shellEn,
  },
};

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: typeof resources.en;
    enableSelector: false;
    strictKeyChecks: true;
    returnNull: false;
  }
}

export const i18n = i18next;

function saveLanguage(language: string) {
  const supported = resolveLanguage(language);
  if (typeof document !== "undefined") {
    document.documentElement.lang = supported;
  }

  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, supported);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

i18n.on("languageChanged", saveLanguage);

export const i18nReady = i18n.use(initReactI18next).init({
  resources,
  lng: readLanguage(),
  supportedLngs: [...LANGUAGES],
  fallbackLng: DEFAULT_LANGUAGE,
  load: "languageOnly",
  defaultNS: "common",
  initAsync: false,
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
});

export function getLanguage(): Language {
  return DEFAULT_LANGUAGE;
}

export function getLocale(): string {
  return "en-US";
}

export function setLanguage(language: Language) {
  return i18n.changeLanguage(resolveLanguage(language));
}
