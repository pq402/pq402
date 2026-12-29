import { asOf, challenges, challengeUrl, number, place } from '@/content/challenges';
import { Unbroken } from './ui';
import css from './SchemeTable.module.css';

/** All ten challenges, in the table that /quantum uses for signature schemes. */
export function ChallengeTable() {
  return (
    <table className={css.table} data-links>
      <caption className="sr-only">PQ402’s result in each challenge, as of {asOf}</caption>
      <thead><tr><th scope="col">Challenge</th><th scope="col">Our result</th><th scope="col">Rank</th><th scope="col">What it asked for</th></tr></thead>
      <tbody>
        {challenges.map(({ id, name, asked, score }) => (
          <tr key={id}>
            <th scope="row"><b><a href={challengeUrl(id)}>{name}</a></b><small>Challenge {id}</small></th>
            <td data-label="Our result"><span>{score ? <>{number(score.value)} {score.unit}<small>{score.measures}</small></> : 'Passed'}</span></td>
            <td data-label="Rank"><span>{score ? <>{score.tied ?? `${place(score.rank)} of ${score.of}`}{score.tied && <small>Listed {place(score.rank)} of {score.of}</small>}</> : 'No leaderboard'}</span></td>
            <td data-label="Asked for"><span><Unbroken>{asked}</Unbroken></span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
