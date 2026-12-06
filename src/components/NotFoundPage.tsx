import React, { useEffect } from 'react';
import { ArrowLeft, Home } from 'lucide-react';

interface NotFoundPageProps {
  attemptedPath?: string;
  reason?: string;
  onReturnHome: () => void;
  onGoBack?: () => void;
}

const IMAGE_404_SRC = '/assets/aistudio/image_04b257da.png';

export const NotFoundPage: React.FC<NotFoundPageProps> = ({
  reason,
  onReturnHome,
  onGoBack,
}) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' || e.code === 'Enter') {
        e.preventDefault();
        onReturnHome();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onReturnHome]);

  const handleBack = onGoBack ?? onReturnHome;

  return (
    <main
      data-testid="not-found-page"
      className="fixed inset-0 z-50 bg-[#06090e] text-slate-100 overflow-hidden select-none"
    >
      {/* Screen-reader & DOM landmark title */}
      <h1 className="sr-only">
        404 — Looks like you drifted off the track. {reason || "The page you're looking for doesn't exist."}
      </h1>

      {/* =====================================================================
          DESKTOP & MOBILE LANDSCAPE: True full-screen edge-to-edge 1667:943 stage
          with hairline-bordered glass CTAs locked directly below the subtitle
         ===================================================================== */}
      <div className="hidden landscape:flex items-center justify-center fixed inset-0 w-full h-full overflow-hidden">
        <div
          className="relative shrink-0"
          style={{
            width: 'max(100vw, calc(100dvh * 1667 / 943))',
            height: 'max(100dvh, calc(100vw * 943 / 1667))',
            containerType: 'size',
          }}
        >
          <img
            src={IMAGE_404_SRC}
            alt="404 — Looks like you drifted off the track. The page you're looking for doesn't exist."
            className="w-full h-full object-fill block pointer-events-none"
          />

          {/* Action buttons anchored directly underneath "The page you're looking for doesn't exist." */}
          <div
            className="absolute flex items-center"
            style={{
              left: '7.8%',
              top: '77.2%',
              gap: 'max(10px, 1.35cqw)',
            }}
          >
            <button
              type="button"
              data-testid="btn-404-return-home-landscape"
              onClick={onReturnHome}
              className="inline-flex items-center justify-center whitespace-nowrap rounded-[7px] font-medium uppercase text-white/95 backdrop-blur-md transition-all duration-200 hover:bg-[#181c22]/80 hover:border-[#eb8954] hover:shadow-[0_0_20px_rgba(211,117,68,0.28)] active:scale-[0.98] cursor-pointer"
              style={{
                height: 'max(34px, 6.2cqh)',
                paddingInline: 'max(14px, 1.75cqw)',
                gap: 'max(7px, 0.72cqw)',
                fontSize: 'max(10px, 0.88cqw)',
                letterSpacing: '0.14em',
                backgroundColor: 'rgba(13, 16, 20, 0.62)',
                border: '1px solid rgba(211, 117, 68, 0.88)',
              }}
            >
              <Home
                aria-hidden="true"
                className="shrink-0"
                style={{ width: '1.2em', height: '1.2em', strokeWidth: 1.65 }}
              />
              <span>Return to Track</span>
            </button>

            <button
              type="button"
              data-testid="btn-404-go-back-landscape"
              onClick={handleBack}
              className="inline-flex items-center justify-center whitespace-nowrap rounded-[7px] font-medium uppercase text-white/90 backdrop-blur-md transition-all duration-200 hover:bg-white/10 hover:border-white/55 active:scale-[0.98] cursor-pointer"
              style={{
                height: 'max(34px, 6.2cqh)',
                paddingInline: 'max(14px, 1.65cqw)',
                gap: 'max(7px, 0.65cqw)',
                fontSize: 'max(10px, 0.88cqw)',
                letterSpacing: '0.14em',
                backgroundColor: 'rgba(20, 22, 26, 0.45)',
                border: '1px solid rgba(255, 255, 255, 0.28)',
              }}
            >
              <ArrowLeft
                aria-hidden="true"
                className="shrink-0"
                style={{ width: '1.2em', height: '1.2em', strokeWidth: 1.65 }}
              />
              <span>Go Back</span>
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          MOBILE PORTRAIT: True full-screen edge-to-edge F1 backdrop focused cleanly
          on the drifting car below while 404 & CTAs sit cleanly in the dark upper sky
         ===================================================================== */}
      <div className="flex landscape:hidden relative w-full h-full flex-col px-6 pt-6 pb-8">
        <div className="fixed inset-0 pointer-events-none">
          <img
            src={IMAGE_404_SRC}
            alt="Turbo Drifter 404 track background"
            className="w-full h-full object-cover object-[76%_56%]"
          />
          {/* Cinematic dark scrim keeping upper sky typography crisp while leaving the F1 car bright below */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(6,9,14,0.92) 0%, rgba(6,9,14,0.82) 34%, rgba(6,9,14,0.18) 56%, rgba(6,9,14,0.35) 100%)',
            }}
          />
        </div>

        {/* Top editorial brand lockup */}
        <header className="relative z-10">
          <div className="flex items-center gap-2 text-sm font-bold tracking-[0.22em] uppercase">
            <span className="text-white">TURBO</span>
            <span className="text-[#e85334]">DRIFTER</span>
          </div>
          <p className="mt-1 text-[9.5px] tracking-[0.28em] uppercase text-slate-400">
            DRIVE · DRIFT · DOMINATE
          </p>
        </header>

        {/* Main 404 headline + buttons positioned cleanly above the F1 car */}
        <div className="relative z-10 mt-6">
          <div className="text-[76px] font-thin leading-none tracking-[-0.02em] text-white/95">
            404
          </div>
          <h2 className="mt-2.5 text-[24px] font-semibold leading-[1.18] text-white">
            Looks like you drifted
            <br />
            off the track.
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-300/85 max-w-xs">
            {reason || "The page you're looking for doesn't exist."}
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-testid="btn-404-return-home"
              onClick={onReturnHome}
              className="inline-flex items-center justify-center whitespace-nowrap min-h-[42px] px-4 rounded-[7px] text-[11px] font-medium uppercase tracking-[0.14em] text-white/95 backdrop-blur-md transition-all duration-200 hover:bg-[#181c22]/80 hover:border-[#eb8954] active:scale-[0.98] cursor-pointer gap-2"
              style={{
                backgroundColor: 'rgba(13, 16, 20, 0.68)',
                border: '1px solid rgba(211, 117, 68, 0.88)',
              }}
            >
              <Home aria-hidden="true" className="w-3.5 h-3.5 stroke-[1.65] shrink-0" />
              <span>Return to Track</span>
            </button>

            <button
              type="button"
              data-testid="btn-404-go-back"
              onClick={handleBack}
              className="inline-flex items-center justify-center whitespace-nowrap min-h-[42px] px-4 rounded-[7px] text-[11px] font-medium uppercase tracking-[0.14em] text-white/90 backdrop-blur-md transition-all duration-200 hover:bg-white/10 hover:border-white/55 active:scale-[0.98] cursor-pointer gap-2"
              style={{
                backgroundColor: 'rgba(20, 22, 26, 0.52)',
                border: '1px solid rgba(255, 255, 255, 0.28)',
              }}
            >
              <ArrowLeft aria-hidden="true" className="w-3.5 h-3.5 stroke-[1.65] shrink-0" />
              <span>Go Back</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
};
