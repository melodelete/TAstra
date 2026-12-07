import { EqPanel } from "../components/player/EqPanel";
import { SpatialPanel } from "../components/player/SpatialPanel";

export function Equalizer() {
  return (
    <div className="eq-page">
      <header className="eq-page-header">
        <div>
          <p className="eq-page-eyebrow">Audio Processing</p>
          <h1>Equalizer</h1>
          <p>
            Shape the sound in Standard and Exclusive DSP. Bit-perfect playback
            stays untouched.
          </p>
        </div>
      </header>
      <EqPanel />
      <SpatialPanel />
    </div>
  );
}
