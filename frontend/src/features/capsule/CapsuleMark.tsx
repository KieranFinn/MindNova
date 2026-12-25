/** 一颗斜放的胶囊，一半实一半空。 */
export function CapsuleMark() {
  return (
    <svg className="capsule-mark" viewBox="0 0 24 24" aria-hidden="true">
      <g transform="rotate(-42 12 12)">
        <rect x="2.5" y="7.5" width="19" height="9" rx="4.5" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M12 7.5h5a4.5 4.5 0 0 1 0 9h-5z" fill="currentColor" />
      </g>
    </svg>
  );
}
