// TV home: the top of the screen shows the title the remote is on (backdrop, name, year, rating, genres,
// two lines of story). No buttons here: OK on the poster opens it.
import type { Item } from '../types';
import { genreLabel, useLang } from '../i18n';
import { useTvFocusItem } from './tvFocus';
import './tv.css';

export function TvSpotlight({ fallback }: { fallback?: Item | null }) {
  const lang = useLang();
  const item = useTvFocusItem() || fallback || null;
  if (!item) return <div className="tv-spot" />;
  const genres = (item.genres || []).slice(0, 3).map((g) => genreLabel(g, lang)).filter(Boolean);
  return (
    <div className="tv-spot">
      {item.background ? <img key={item.background} className="tv-spot-bg" src={item.background} alt="" />
        : item.poster ? <img key={item.poster} className="tv-spot-bg tv-spot-bg-poster" src={item.poster} alt="" /> : null}
      <div className="tv-spot-shade" />
      <div className="tv-spot-text">
        {item.logo ? <img className="tv-spot-logo" src={item.logo} alt={item.name} /> : <h1 className="tv-spot-title">{item.name}</h1>}
        <div className="tv-spot-meta">
          {item.year ? <span>{item.year}</span> : null}
          {item.imdbRating ? <span className="tv-spot-imdb">IMDb {item.imdbRating.toFixed(1)}</span> : null}
          {genres.map((g) => <span key={g}>{g}</span>)}
        </div>
        {item.description ? <p className="tv-spot-desc">{item.description}</p> : null}
      </div>
    </div>
  );
}
