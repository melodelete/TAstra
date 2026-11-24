import type { ReactNode } from 'react';
import HomeExpandableGrid from './HomeExpandableGrid';
import { HomeCollectionCard, HomeAlbumCard } from './HomeMediaCards';

export interface HomeSectionHeaderProps {
  title: string;
  action?: ReactNode;
  children?: ReactNode;
}

export function HomeSectionHeader({ title, action, children }: HomeSectionHeaderProps) {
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

export function HomeSection({ header, children, gridClassName = 'home-media-grid' }: HomeSectionProps) {
  return (
    <section className="home-section">
      {header}
      <div className={gridClassName}>{children}</div>
    </section>
  );
}

export interface HomeExpandingSectionProps extends Omit<HomeSectionProps, 'gridClassName'> {
  initialRows?: number;
  maxRows?: number;
}

export function HomeExpandingSection({ header, children, initialRows = 2, maxRows }: HomeExpandingSectionProps) {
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

export function HomeAlbumSection({ header, items, onOpen, onPlay, maxRows, initialRows = 2, reason }: {
  header: ReactNode;
  items: ReadonlyArray<{ id: string; title: string; artist: string; artworkHash: string | null; playback: { playing: boolean; pending: boolean; disabled: boolean } }>;
  onOpen: (id: string) => void;
  onPlay: (id: string) => void;
  maxRows?: number;
  initialRows?: number;
  reason: string;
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
        )}
      />
    </section>
  );
}

export function HomeCollectionSection({ header, items, onOpen, onPlay, maxRows, initialRows = 2, hoverPlayback = false, playlist = false, favorites = false, revealTitle = false, revealSubtitle, subtitleDetail }: {
  header: ReactNode;
  items: ReadonlyArray<{ id: string; title: string; subtitle: ReactNode; artworkHash: string | null; playback: { playing: boolean; pending: boolean; disabled: boolean } }>;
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