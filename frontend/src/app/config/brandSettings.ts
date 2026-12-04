export interface BrandConfig {
  name: string;
  subtitle: string;
  logo: string;
  countryNames: boolean;
  primary: string;
  accent: string;
}

export interface BrandEnvironment {
  VITE_BRAND_NAME?: string;
  VITE_BRAND_SUBTITLE?: string;
  VITE_COUNTRY_NAMES_AS_TEAMS?: string;
  VITE_BRAND_LOGO?: string;
  VITE_BRAND_PRIMARY?: string;
  VITE_BRAND_ACCENT?: string;
}

export const DEFAULT_BRAND: BrandConfig = {
  name: "GCC",
  subtitle: "Cybersecurity 2026",
  logo: "/brand/gcc-mark.svg",
  countryNames: true,
  primary: "#E4FA48",
  accent: "#697EF6",
};

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const LOCAL_LOGO_PATH = /^\/(?!\/)[a-z0-9._/-]+$/i;

function valueOrDefault(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed || fallback;
}

function colorOrDefault(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed && HEX_COLOR.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function logoOrDefault(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  if (!trimmed || !LOCAL_LOGO_PATH.test(trimmed)) {
    return fallback;
  }

  if (trimmed.split("/").some((part) => {
    return part === "." || part === ".."
  })) {
    return fallback;
  }

  return trimmed;
}

export function createBrandConfig(environment: BrandEnvironment): BrandConfig {
  const name = valueOrDefault(environment.VITE_BRAND_NAME, DEFAULT_BRAND.name);
  const isGcc = name === DEFAULT_BRAND.name;
  const countryNames = environment.VITE_COUNTRY_NAMES_AS_TEAMS?.trim().toLowerCase();
  return {
    name,
    subtitle: valueOrDefault(environment.VITE_BRAND_SUBTITLE, isGcc ? DEFAULT_BRAND.subtitle : ""),
    logo: logoOrDefault(environment.VITE_BRAND_LOGO, isGcc ? DEFAULT_BRAND.logo : "/brand/forcad-mark.svg"),
    countryNames: countryNames === "true" || (countryNames !== "false" && isGcc),
    primary: colorOrDefault(
      environment.VITE_BRAND_PRIMARY,
      DEFAULT_BRAND.primary,
    ),
    accent: colorOrDefault(
      environment.VITE_BRAND_ACCENT,
      DEFAULT_BRAND.accent,
    ),
  };
}

export function brandLoadingLogo(logo: string): string {
  return logo === DEFAULT_BRAND.logo ? "/brand/gcc-loader.svg" : logo;
}
