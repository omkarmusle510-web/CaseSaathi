import React from "react";

function LandingIcon({ name, size = 16, filled = false }) {
  if (name === "shield") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3 19.5 6v5.2c0 4.8-3.1 7.9-7.5 9.8-4.4-1.9-7.5-5-7.5-9.8V6L12 3Z" />
      </svg>
    );
  }
  if (name === "compass") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <polygon points="15.5 8.5 13.7 13.7 8.5 15.5 10.3 10.3 15.5 8.5" />
      </svg>
    );
  }
  if (name === "document") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6.5 3.5h7.5l4.5 4.5V19.5a1.5 1.5 0 0 1-1.5 1.5h-10.5A1.5 1.5 0 0 1 5 19.5v-14.5a1.5 1.5 0 0 1 1.5-1.5Z" />
        <path d="M14 3.5V8h4.5M8.5 12.5h7M8.5 16h5" />
      </svg>
    );
  }
  if (name === "clock") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5V12l3.2 2" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

function DecorativeBackdrop() {
  return (
    <div className="landing-backdrop" aria-hidden="true">
      <svg className="landing-wave-right" viewBox="0 0 800 900" fill="none" preserveAspectRatio="none">
        <path d="M190 0C105 165 60 305 125 465C190 625 140 770 30 900H800V0H190Z" fill="#edf2ea" fillOpacity="0.72" />
        <path d="M140 0C55 180 28 320 105 495C170 645 110 785 0 900" stroke="#dfe7dc" strokeWidth="1.5" />
      </svg>

      <svg className="landing-wave-left" viewBox="0 0 520 420" fill="none">
        <path d="M0 95C110 75 215 125 275 215C335 305 390 365 520 420H0V95Z" fill="#eff3ec" fillOpacity="0.6" />
      </svg>

      <svg className="landing-decor landing-decor-shield" viewBox="0 0 140 160" fill="none">
        <path d="M70 14L122 34V74C122 108 99.5 132.5 70 146C40.5 132.5 18 108 18 74V34L70 14Z" stroke="#c3d0c0" strokeWidth="2.2" />
        <path d="M70 28L108 43V73C108 100 91 119.5 70 131C49 119.5 32 100 32 73V43L70 28Z" stroke="#d5dfd2" strokeWidth="1.5" />
      </svg>

      <svg className="landing-decor landing-decor-scales-left" viewBox="0 0 180 180" fill="none">
        <path d="M90 22V144M58 144H122M44 48H136" stroke="#c3d0c0" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M44 48L24 96H64L44 48Z" stroke="#c3d0c0" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M22 96C22 106 32 114 44 114C56 114 66 106 66 96" stroke="#c3d0c0" strokeWidth="2" />
        <path d="M136 48L116 96H156L136 48Z" stroke="#c3d0c0" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M114 96C114 106 124 114 136 114C148 114 158 106 158 96" stroke="#c3d0c0" strokeWidth="2" />
        <circle cx="90" cy="22" r="5" stroke="#c3d0c0" strokeWidth="2" />
      </svg>

      <svg className="landing-decor landing-decor-scales-right" viewBox="0 0 180 180" fill="none">
        <path d="M90 22V144M58 144H122M44 48H136" stroke="#c7d3c4" strokeWidth="2" strokeLinecap="round" />
        <path d="M44 48L24 96H64L44 48Z" stroke="#c7d3c4" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M22 96C22 106 32 114 44 114C56 114 66 106 66 96" stroke="#c7d3c4" strokeWidth="1.8" />
        <path d="M136 48L116 96H156L136 48Z" stroke="#c7d3c4" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M114 96C114 106 124 114 136 114C148 114 158 106 158 96" stroke="#c7d3c4" strokeWidth="1.8" />
        <circle cx="90" cy="22" r="4.5" stroke="#c7d3c4" strokeWidth="1.8" />
      </svg>

      <svg className="landing-decor landing-decor-sparkle" viewBox="0 0 36 36" fill="none">
        <path d="M18 3L21.5 14.5L33 18L21.5 21.5L18 33L14.5 21.5L3 18L14.5 14.5L18 3Z" fill="#d7e1d4" />
      </svg>
    </div>
  );
}

export default function LandingPage({ onNavigate }) {
  function goTo(view, event) {
    if (event) event.preventDefault();
    if (onNavigate) {
      onNavigate(view);
      return;
    }
    if (typeof window !== "undefined") {
      window.location.hash = `#${view}`;
    }
  }

  return (
    <main className="landing-page">
      <DecorativeBackdrop />

      <div className="landing-container">
        <section className="landing-left" aria-labelledby="landing-brand-heading">
          <h1 id="landing-brand-heading" className="landing-wordmark">
            CaseSaath<span className="landing-wordmark-i">i<span className="landing-sparkle" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 1.5L14.6 9.4L22.5 12L14.6 14.6L12 22.5L9.4 14.6L1.5 12L9.4 9.4L12 1.5Z" />
              </svg>
            </span></span>
          </h1>

          <p className="landing-headline">Your Privacy-First Safety &amp; Legal Companion</p>

          <p className="landing-description">
            A private companion to preserve original evidence, build incident timelines, explore source-led legal guidance, and connect with your Trusted Circle.
          </p>

          <div className="landing-actions">
            <a
              className="landing-cta"
              href="#dashboard"
              onClick={(event) => goTo("dashboard", event)}
            >
              <span>Dashboard</span>
              <LandingIcon name="arrow" size={18} />
            </a>
          </div>

          <nav className="landing-pills" aria-label="CaseSaathi features">
            <a
              className="landing-pill"
              href="#evidence"
              onClick={(event) => goTo("evidence", event)}
            >
              <span className="landing-pill-icon">
                <LandingIcon name="shield" size={16} />
              </span>
              <span>Evidence Vault</span>
            </a>

            <a
              className="landing-pill"
              href="#safepath"
              onClick={(event) => goTo("safepath", event)}
            >
              <span className="landing-pill-icon">
                <LandingIcon name="compass" size={16} />
              </span>
              <span>SafePath Guidance</span>
            </a>

            <a
              className="landing-pill"
              href="#complaint"
              onClick={(event) => goTo("complaint", event)}
            >
              <span className="landing-pill-icon">
                <LandingIcon name="document" size={16} />
              </span>
              <span>Complaint Builder</span>
            </a>
          </nav>
        </section>

        <section className="landing-right" aria-label="CaseSaathi workspace preview">
          <div className="phone-preview-wrap">
            <div className="phone-frame">
              <div className="phone-screen">
                <div className="phone-status-bar" aria-hidden="true">
                  <span className="phone-time">10:14 AM</span>
                  <span className="phone-island" />
                  <span className="phone-indicators">
                    <span className="phone-signal">
                      <i /><i /><i /><i />
                    </span>
                    <span className="phone-battery">
                      <span className="phone-battery-level" />
                    </span>
                  </span>
                </div>

                <div className="phone-app-header">
                  <div className="phone-brand">
                    <span className="phone-brand-icon">
                      <LandingIcon name="shield" size={15} filled />
                    </span>
                    <span>CaseSaathi</span>
                  </div>
                  <span className="phone-badge">Sample Preview</span>
                </div>

                <div className="phone-cards">
                  <button
                    type="button"
                    className="phone-card"
                    onClick={() => goTo("evidence")}
                  >
                    <span className="phone-card-icon">
                      <LandingIcon name="shield" size={18} />
                    </span>
                    <span className="phone-card-body">
                      <strong>Evidence Vault</strong>
                      <span className="phone-card-sub">Original records preserved</span>
                      <span className="phone-card-meta">2 Sample Records &bull; SHA-256 Recorded</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="phone-card"
                    onClick={() => goTo("timeline")}
                  >
                    <span className="phone-card-icon">
                      <LandingIcon name="clock" size={18} />
                    </span>
                    <span className="phone-card-body">
                      <strong>Incident Timeline</strong>
                      <span className="phone-timeline-list">
                        <span className="phone-timeline-item">
                          <span className="phone-timeline-dot" aria-hidden="true" />
                          <span>10:14 AM &bull; Incident documented</span>
                        </span>
                        <span className="phone-timeline-item">
                          <span className="phone-timeline-dot" aria-hidden="true" />
                          <span>11:30 AM &bull; Original preserved</span>
                        </span>
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="phone-card"
                    onClick={() => goTo("safepath")}
                  >
                    <span className="phone-card-icon">
                      <LandingIcon name="compass" size={18} />
                    </span>
                    <span className="phone-card-body">
                      <strong>SafePath Legal Navigator</strong>
                      <span className="phone-card-sub">Source-led information &amp; options</span>
                      <span className="phone-progress" aria-hidden="true">
                        <span className="phone-progress-fill" />
                      </span>
                      <span className="phone-card-meta">Grounded guidance &bull; Citations attached</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="phone-card"
                    onClick={() => goTo("complaint")}
                  >
                    <span className="phone-card-icon">
                      <LandingIcon name="document" size={18} />
                    </span>
                    <span className="phone-card-body">
                      <strong>Complaint Builder</strong>
                      <span className="phone-card-sub">User-prepared draft &bull; Structured PDF</span>
                    </span>
                  </button>
                </div>

                <div className="phone-tabbar" role="navigation" aria-label="Preview feature shortcuts">
                  <button
                    type="button"
                    className="phone-tab is-active"
                    onClick={() => goTo("evidence")}
                  >
                    <LandingIcon name="shield" size={16} filled />
                    <span>Vault</span>
                  </button>
                  <button
                    type="button"
                    className="phone-tab"
                    onClick={() => goTo("timeline")}
                  >
                    <LandingIcon name="clock" size={16} />
                    <span>Timeline</span>
                  </button>
                  <button
                    type="button"
                    className="phone-tab"
                    onClick={() => goTo("safepath")}
                  >
                    <LandingIcon name="compass" size={16} />
                    <span>SafePath</span>
                  </button>
                  <button
                    type="button"
                    className="phone-tab"
                    onClick={() => goTo("complaint")}
                  >
                    <LandingIcon name="document" size={16} />
                    <span>Complaint</span>
                  </button>
                </div>
              </div>
            </div>
            <p className="phone-preview-caption">Sample preview &mdash; illustrative workspace layout, not live user data.</p>
          </div>
        </section>
      </div>
    </main>
  );
}
