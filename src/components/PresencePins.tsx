import React from 'react';
import { colorOf, initialOf } from '../utils/commentAuthor';

const MAX_SHOWN = 3;

/** Who is working on a card, as small round initials on its corner. */
export const PresencePins: React.FC<{ names: string[] }> = ({ names }) => {
  const label = `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} here`;
  return (
    <div className="gn-pins" role="img" aria-label={label} title={label}>
      {names.slice(0, MAX_SHOWN).map((name) => (
        <span key={name} className="gn-pin" style={{ background: colorOf(name) }}>{initialOf(name)}</span>
      ))}
      {names.length > MAX_SHOWN && <span className="gn-pin more">+{names.length - MAX_SHOWN}</span>}
    </div>
  );
};
