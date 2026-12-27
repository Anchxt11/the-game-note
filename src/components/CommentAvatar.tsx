import React from 'react';
import type { CommentAuthor } from '../utils/commentAuthor';

/** Round initial in its author's colour. */
export const CommentAvatar: React.FC<{ author: CommentAuthor; small?: boolean }> = ({ author, small }) => (
  <div
    className="comment-avatar-circle"
    title={author.author_name}
    style={{
      ...(small ? { width: 28, height: 28, fontSize: 13 } : {}),
      ...(author.author_color ? { background: author.author_color, boxShadow: 'none' } : {}),
    }}
  >
    {author.author || 'A'}
  </div>
);
