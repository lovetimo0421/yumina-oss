// The little turkey drawn in SVG. Its own file so places that only need the
// icon (notifications, the support dialog) don't pull in the decorations' CSS.

const FEATHERS = ["#8A4B22", "#C8452B", "#E0662A", "#E8A33A", "#E0662A", "#C8452B", "#8A4B22"];

/** A round little turkey, tail fanned. Shared with the hosted canteen event. */
export function TurkeyGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      {FEATHERS.map((color, i) => (
        <g key={i} transform={`rotate(${-72 + i * 24} 20 25)`}>
          <ellipse cx="20" cy="11" rx="4.4" ry="10.5" fill={color} />
          <ellipse cx="20" cy="5.6" rx="2.2" ry="3.2" fill="#F5D8A8" opacity="0.35" />
        </g>
      ))}
      <path d="M16.6 35.6l-1.2 2.4M23.4 35.6l1.2 2.4" stroke="#E8A33A" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="27" r="9" fill="#7A4524" />
      <ellipse cx="20" cy="30" rx="5.6" ry="5" fill="#A8703F" />
      <circle cx="20" cy="18.2" r="5.2" fill="#93592F" />
      <circle cx="18.1" cy="17.4" r="1" fill="#2B1A10" />
      <circle cx="21.9" cy="17.4" r="1" fill="#2B1A10" />
      <circle cx="18.4" cy="17.1" r="0.35" fill="#FFF4E0" />
      <circle cx="22.2" cy="17.1" r="0.35" fill="#FFF4E0" />
      <path d="M18.8 19.2h2.4L20 21.2z" fill="#F2B33D" />
      <path d="M20.7 20c1.5 1.5.6 3.4-.2 3.6-.6-.9-.8-2.4.2-3.6z" fill="#D7393B" />
      <circle cx="16.4" cy="20" r="1.1" fill="#E8836B" opacity="0.6" />
      <circle cx="23.6" cy="20" r="1.1" fill="#E8836B" opacity="0.6" />
    </svg>
  );
}
