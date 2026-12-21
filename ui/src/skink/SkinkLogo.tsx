// The app icon's skink (branding/icon.svg) without its green tile, in the
// current text color, so it reads in light and dark themes alike. The eye is
// a hole in the body, cut by the even-odd rule.
export function SkinkLogo({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="13.5 13.6 72 72"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Skink"
      data-testid="skink-logo"
    >
      <path
        d="M49 32 39 22l-8 1m9-1-2-6m22 22 10 8 9-4m-9 4 7 5M37 56 24 50l-5 7m5-7-6-4M53 61l4-12 7-2"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="M83 23c0 4-9 12-18 14-12 1-24 1-26 9-3 10 19 7 25 19 7 14-12 24-27 19-14-4-19-15-14-21 1 13 15 19 25 15 9-4 7-10-4-12-12-2-23-9-20-22 3-14 19-20 32-19 8-7 24-9 27-2ZM69 24.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z"
        fill="currentColor"
        fillRule="evenodd"
      />
    </svg>
  );
}
