/** A page with one highlighted line: the product's idea, in the mark. */
export function Brand() {
    return <div className="brand"><svg className="brand-mark" width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true"><rect x="3.5" y="2.5" width="19" height="21" rx="4.5" fill="currentColor"/><rect x="7.5" y="7.5" width="11" height="2" rx="1" fill="var(--mark-line,#fff)" opacity=".6"/><rect x="7.5" y="11.5" width="11" height="3.2" rx="1.2" fill="var(--hl)"/><rect x="7.5" y="16.5" width="6.5" height="2" rx="1" fill="var(--mark-line,#fff)" opacity=".6"/></svg><span className="brand-word">docground</span></div>;
}
