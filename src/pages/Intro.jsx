import { Link } from 'react-router-dom';
import heroPic from '../assets/hero-pic.jpg';

export default function Intro() {
  return (
    <main className="screen">
      <div className="hero">
        <div className="hero-float">
          <div className="hero-frame">
            <img src={heroPic} alt="بوصلة على خريطة قديمة" width="440" height="440" draggable="false" />
          </div>
        </div>
        <div className="hero-glow" aria-hidden="true" />
      </div>

      <div className="intro-text">
        <h1>
          <span>منصة الحوت</span> <span>في الدراسات والتاريخ</span>
        </h1>
        <p className="teacher">
          للأستاذ محمد المرسي <span aria-hidden="true">🧭</span>
        </p>
        <Link to="/home" className="btn">انقر للدخول</Link>
      </div>
    </main>
  );
}
