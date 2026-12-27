import { GITHUB } from '@/content/site-map';
import { icons } from './social-icons';
import css from './GitHubStar.module.css';

const Logo = () => <svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons.github} /></svg>;
const link = { href: GITHUB, target: '_blank', rel: 'noopener noreferrer' };
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Links to the repository from the header. Shows a number only when githubStars() has one. */
export const StarPill = ({ stars }: { stars: number | null }) => (
  <a {...link} className={`${css.pill} desktop-only`} data-star-pill aria-label={stars === null ? 'Star PQ402 on GitHub' : `Star PQ402 on GitHub, ${stars} stars`}>
    <Logo />{stars === null ? <span>GitHub</span> : <><span>Star</span><span className={css.count}>{compact.format(stars)}</span></>}
  </a>
);

export const StarCard = ({ children }: { children: string }) => (
  <aside className={css.card} aria-label="Open source">
    <p>{children}</p>
    <a {...link} className={css.pill}><Logo /><span>Star pq402/pq402 on GitHub</span></a>
  </aside>
);
