import referenceImage from "../casesaathi-landing.png";
import "./landing.css";

export default function LandingPage() {
  return (
    <main className="landing-page">
      <div className="landing-layout">
        <div className="landing-content">
          <div className="landing-intro">
            <h1 className="landing-title">
              CaseSaathi<span className="landing-rays" aria-hidden="true"><i /><i /><i /></span>
            </h1>
            <p className="landing-tagline">From <strong>Incident to Action.</strong></p>
            <p className="landing-slogan">Saboot safe rakho, incident track karo, aur sahi action lo.</p>
            <a className="landing-start" href="#dashboard">Get Started <span aria-hidden="true">→</span></a>
          </div>
          <div className="landing-art">
            <img
              src={referenceImage}
              width="1671"
              height="941"
              alt="CaseSaathi smartphone mockup showing Add Evidence, Build Timeline, Legal Guidance, and Prepare Complaint. Around the phone are Evidence Preservation, Timeline Reconstruction, Legal Awareness, and Safety Button."
            />
          </div>
          <dl className="landing-details">
            <div className="landing-category">
              <dt>Category</dt>
              <dd>Engineering &amp; Technology</dd>
            </div>
            <div className="landing-team">
              <dt>Team</dt>
              <dd>4 Members</dd>
            </div>
          </dl>
        </div>
      </div>
      <div className="landing-waves" aria-hidden="true" />
    </main>
  );
}
