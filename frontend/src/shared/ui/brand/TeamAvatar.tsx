import { useState } from "react";
import { UsersRound } from "lucide-react";
import { SERVER_URL } from "@/shared/config/urls";
import { useTranslation } from "react-i18next";
import { resolveTeamFlagInfo } from "@/shared/lib/teamCountry";

function resolveImageSource(src?: string) {
  if (!src) {
    return undefined;
  }

  try {
    return new URL(src, `${SERVER_URL}/`).href;
  } catch {
    return src;
  }
}

export function TeamAvatar({
  name,
  src,
  size = "normal",
  showFallbackIcon = false,
  countryMode = false,
  decorative = false,
}: {
  name: string;
  src?: string;
  size?: "small" | "normal" | "large";
  showFallbackIcon?: boolean;
  countryMode?: boolean;
  decorative?: boolean;
}) {
  const { t } = useTranslation("common");
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // Relative team logos are hosted by the same ForcAD server as the API.
  const flag = countryMode ? resolveTeamFlagInfo({
    name,
    logo_path: src,
  }, true) : null;
  const imageSrc = resolveImageSource(flag?.url ?? src?.trim());
  const showImage = Boolean(imageSrc && failedSrc !== imageSrc);

  if (!showImage && !showFallbackIcon) {
    return null;
  }

  return (
    <span className={`team-avatar team-avatar--${size}${flag ? " team-avatar--flag" : ""}`} aria-hidden={decorative || undefined}>
      {showImage ? (
        <img
          src={imageSrc}
          alt={decorative ? "" : t(flag ? "team.flagAlt" : "team.logoAlt", {
            name
          })}
          loading="lazy"
          onError={() => {
            return setFailedSrc(imageSrc ?? null)
          }}
        />
      ) : (
        <span aria-hidden="true">
          <UsersRound size={17} strokeWidth={1.8} />
        </span>
      )}
    </span>
  );
}
