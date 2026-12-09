/** @jsxImportSource preact */

import { Star } from "lucide-preact";
import { useState } from "preact/hooks";

export interface StarButtonProps {
  snippetId: number;
  initialStarred: boolean;
  initialCount: number;
}

export default function StarButton({
  snippetId,
  initialStarred,
  initialCount,
}: StarButtonProps) {
  const [starred, setStarred] = useState(initialStarred);
  const [count, setCount] = useState(initialCount);
  const [pending, setPending] = useState(false);

  const toggle = () => {
    if (pending) return;
    setPending(true);
    fetch(`/api/snippets/${snippetId}/star`, {
      method: starred ? "DELETE" : "POST",
    })
      .then((res) => {
        if (res.status === 401) {
          location.href = "/login";
          return null;
        }
        return res.json();
      })
      .then((data: { starred: boolean; count: number } | null) => {
        if (!data) return;
        setStarred(data.starred);
        setCount(data.count);
      })
      .finally(() => setPending(false));
  };

  return (
    <button
      type="button"
      className={starred ? "star-btn starred" : "star-btn"}
      onClick={toggle}
      disabled={pending}
      title={starred ? "Remove star" : "Star snippet"}
    >
      <Star size={13} fill={starred ? "currentColor" : "none"} />
      <span>{count}</span>
    </button>
  );
}
