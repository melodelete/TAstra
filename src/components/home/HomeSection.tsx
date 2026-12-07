import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import HomeExpandableGrid from "./HomeExpandableGrid";
import { HomeCollectionCard, HomeAlbumCard } from "./HomeMediaCards";

export interface HomeSectionHeaderProps {
  title: string;
  action?: ReactNode;
  children?: ReactNode;
}

export function HomeSectionHeader({
  title,
  action,
  children,
}: HomeSectionHeaderProps) {
  return (
    <header className="home-section-header">
      <h2 className="home-section-title">{title}</h2>
      {action && <div className="home-section-action">{action}</div>}
      {children && <div className="home-section-action">{children}</div>}
    </header>
  );
}

export interface HomeSectionProps {
  header: ReactNode;
  children: ReactNode;
  gridClassName?: string;
}

export function HomeSection({
  header,
  children,
  gridClassName = "home-media-grid",
}: HomeSectionProps) {
  return (
    <section className="home-section">
      {header}
      <div className={gridClassName}>{children}</div>
    </section>
  );
}

export interface HomeExpandingSectionProps extends Omit<
  HomeSectionProps,
  "gridClassName"
> {
  initialRows?: number;
  maxRows?: number;
}

export function HomeExpandingSection({
  header,
  children,
  initialRows = 2,
  maxRows,
}: HomeExpandingSectionProps) {
  return (
    <section className="home-section home-section--expanding">
      {header}
      <HomeExpandableGrid
        items={Array.isArray(children) ? children : [children]}
        initialRows={initialRows}
        maxRows={maxRows}
        getKey={(item: ReactNode) => (item as any)?.key ?? String(item)}
        renderItem={(item) => item}
      />
    </section>
  );
}

export function HomeShelf({ children }: { children: ReactNode }) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const update = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setCanScrollLeft(track.scrollLeft > 4);
    setCanScrollRight(
      track.scrollLeft + track.clientWidth < track.scrollWidth - 4,
    );
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    update();
    track.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(track);
    return () => {
      track.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [children, update]);

  const scroll = (direction: -1 | 1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({
      left: direction * Math.max(240, track.clientWidth * 0.8),
      behavior: "smooth",
    });
  };

  return (
    <div className="home-shelf">
      <div className="home-shelf-track" ref={trackRef}>
        {children}
      </div>
      <div className="home-shelf-navigation" aria-hidden="false">
        <button
          type="button"
          onClick={() => scroll(-1)}
          disabled={!canScrollLeft}
          aria-label="Scroll left"
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          onClick={() => scroll(1)}
          disabled={!canScrollRight}
          aria-label="Scroll right"
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}

export function HomeAlbumSection({
  header,
  items,
  onOpen,
  onPlay,
  reason,
}: {
  header: ReactNode;
  items: ReadonlyArray<{
    id: string;
    title: string;
    artist: string;
    artworkHash: string | null;
    playback: { playing: boolean; pending: boolean; disabled: boolean };
  }>;
  onOpen: (id: string) => void;
  onPlay: (id: string) => void;
  reason: string;
}) {
  return (
    <section className="home-section">
      {header}
      <HomeShelf>
        {items.map((item) => (
          <HomeAlbumCard
            key={item.id}
            title={item.title}
            subtitle={item.artist}
            artworkHash={item.artworkHash}
            playback={item.playback}
            onPlay={() => onPlay(item.id)}
            onOpen={() => onOpen(item.id)}
            reason={reason}
          />
        ))}
      </HomeShelf>
    </section>
  );
}

export function HomeCollectionSection({
  header,
  items,
  onOpen,
  onPlay,
  maxRows,
  initialRows = 2,
  hoverPlayback = false,
  playlist = false,
  favorites = false,
  revealTitle = false,
  revealSubtitle,
  subtitleDetail,
}: {
  header: ReactNode;
  items: ReadonlyArray<{
    id: string;
    title: string;
    subtitle: ReactNode;
    artworkHash: string | null;
    playback: { playing: boolean; pending: boolean; disabled: boolean };
  }>;
  onOpen: (id: string) => void;
  onPlay: (id: string) => void;
  maxRows?: number;
  initialRows?: number;
  hoverPlayback?: boolean;
  playlist?: boolean;
  favorites?: boolean;
  revealTitle?: boolean;
  revealSubtitle?: string;
  subtitleDetail?: string;
}) {
  return (
    <section className="home-section home-section--expanding">
      {header}
      <HomeExpandableGrid
        items={items}
        initialRows={initialRows}
        maxRows={maxRows}
        getKey={(item) => item.id}
        renderItem={(item) => (
          <HomeCollectionCard
            key={item.id}
            title={item.title}
            subtitle={item.subtitle}
            artworkHash={item.artworkHash}
            playback={item.playback}
            onPlay={() => onPlay(item.id)}
            onOpen={() => onOpen(item.id)}
            hoverPlayback={hoverPlayback}
            playlist={playlist}
            favorites={favorites}
            revealTitle={revealTitle}
            revealSubtitle={revealSubtitle}
            subtitleDetail={subtitleDetail}
          />
        )}
      />
    </section>
  );
}
