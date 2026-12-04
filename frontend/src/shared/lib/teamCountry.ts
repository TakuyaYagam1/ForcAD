import { countryFlagCatalog } from "./countryFlagCatalog.ts";

const supportedCodes = new Set(countryFlagCatalog.map(([code]) => code));
const normalizedName = (name: string) => name.trim().normalize("NFC").toLowerCase();
const nameToCode = new Map<string, string>();

export const countryNames = countryFlagCatalog.flatMap(([code, name, ...aliases]) => {
  if (!name) {
    return [];
  }

  for (const label of [name, ...aliases]) {
    nameToCode.set(normalizedName(label), code);
  }

  return [name];
}).sort((first, second) => first.localeCompare(second, "en"));

export interface TeamFlagInfo {
  url: string;
}

interface TeamFlagSource {
  name?: string | null;
  logo_path?: string | null;
}

export function resolveTeamFlagInfo(team: TeamFlagSource, countryMode: boolean): TeamFlagInfo | null {
  const logo = team.logo_path?.trim();
  const explicit = logo && /^\/brand\/flags\/([a-z]{2}(?:-[a-z]{2,3})?)\.svg$/.exec(logo);
  if (explicit && supportedCodes.has(explicit[1])) {
    return {
      url: explicit[0]
    };
  }

  if (!countryMode) {
    return null;
  }

  if (logo) {
    const local = /^\/(?:api\/v1\/client\/)?team-logos\/([^/?#]+)$/.exec(logo);
    if (!local) {
      return null;
    }

    try {
      const name = decodeURIComponent(local[1]);
      const hasControl = Array.from(name).some((character) => {
        const code = character.codePointAt(0)!;
        return code < 32 || code === 127;
      });
      if (!hasControl && /^[^/\\]+\.(?:svg|png|jpe?g|webp|gif)$/i.test(name)) {
        return {
          url: logo
        };
      }
    } catch {
      return null;
    }

    return null;
  }

  const code = team.name ? nameToCode.get(normalizedName(team.name)) : undefined;
  return code ? {
    url: `/brand/flags/${code}.svg`
  } : null;
}
