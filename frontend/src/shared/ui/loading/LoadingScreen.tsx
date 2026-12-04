import { brand, brandLoadingLogo } from "@/app/config/brand";

export function LoadingScreen({ label, fullscreen = false }: {
  label: string;
  fullscreen?: boolean;
}) {
  const loadingLogo = brandLoadingLogo(brand.logo);

  return (
    <div
      className={fullscreen ? "page-loader page-loader--fullscreen" : "page-loader"}
      role="status"
      aria-busy="true"
    >
      <div className="page-loader__signal">
        {loadingLogo !== brand.logo ? (
          <picture>
            <source media="(prefers-reduced-motion: reduce)" srcSet={brand.logo} />
            <img className="page-loader__mark" src={loadingLogo} width={190} height={116} alt="" />
          </picture>
        ) : (
          <img className="page-loader__mark loading-logo--pulse" src={brand.logo} width={190} height={116} alt="" />
        )}
        <div className="page-loader__body">
          <p className="page-loader__label">{label}</p>
        </div>
      </div>
    </div>
  );
}
