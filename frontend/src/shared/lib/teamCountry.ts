// Asset filenames from public/brand/flags. Tournament rosters belong in ForcAD.
const codes = `
ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be
bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz ca cc cd
cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm
do dz ec ee eg eh er es et eu fi fj fk fm fo fr ga gb gb-eng gb-nir
gb-sct gb-wls gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk
hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke
kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv
ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv
mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf
pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc
sd se sg sh si sj sk sl sm sn so sr ss st sv sx sy sz tc td
tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug um un us uy
uz va vc ve vg vi vn vu wf ws xk ye yt za zm zw
`.trim().split(/\s+/);
const supportedCodes = new Set(codes);
const labels = new Intl.DisplayNames("en", {
  type: "region",
  fallback: "none",
});
const exceptions: Readonly<Record<string, string>> = {
  tr: "Turkey"
};
const normalizedName = (name: string) => name.trim().normalize("NFC").toLowerCase();
const nameToCode = new Map<string, string>();

export const countryNames = codes.flatMap((code) => {
  if (code.length !== 2 || code === "un") {
    return [];
  }

  const standard = labels.of(code.toUpperCase());
  const name = exceptions[code] ?? standard;
  if (!name || name === "Unknown Region") {
    return [];
  }

  nameToCode.set(normalizedName(name), code);
  if (standard) {
    nameToCode.set(normalizedName(standard), code);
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

  if (logo && /^\/team-logos\/[a-z0-9][a-z0-9._-]*\.(?:svg|png|jpe?g|webp|gif)$/i.test(logo)) {
    return {
      url: logo
    };
  }

  const code = team.name ? nameToCode.get(normalizedName(team.name)) : undefined;
  return code ? {
    url: `/brand/flags/${code}.svg`
  } : null;
}
