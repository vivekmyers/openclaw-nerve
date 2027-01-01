import NerveLogo from './NerveLogo';

/** The lockup: the mark in its own orange and the name in Plex Mono. `still` rests the mark. */
export function Wordmark({ still = false, boot = false }: { still?: boolean; boot?: boolean }) {
  return (
    <span className={boot ? 'nerve-wordmark nerve-wordmark--boot' : 'nerve-wordmark'}>
      <NerveLogo size={22} static={still} />
      <span className="nerve-wordmark-name">nerve</span>
    </span>
  );
}
