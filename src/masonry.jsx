import { useLayoutEffect, useRef } from 'react';

export function Masonry({ children, className }) {
  const container = useRef(null);

  useLayoutEffect(() => {
    if (typeof ResizeObserver !== 'function') return;
    const grid = container.current;
    let frame = 0;
    let gridWidth;
    let columnWidth;
    let heights = new WeakMap();

    function arrange() {
      frame = 0;
      gridWidth = grid.clientWidth;
      if (!gridWidth) return;
      const styles = getComputedStyle(grid);
      const minimum = parseFloat(styles.getPropertyValue('--masonry-min-width'));
      const gap = parseFloat(styles.getPropertyValue('--masonry-gap'));
      const columns = Math.max(1, Math.floor((gridWidth + gap) / (minimum + gap)));
      const width = (gridWidth - (columns - 1) * gap) / columns;
      if (width !== columnWidth) {
        columnWidth = width;
        heights = new WeakMap();
        grid.style.setProperty('--masonry-column-width', width + 'px');
      }
      grid.dataset.masonryReady = '';

      const cards = Array.from(grid.children);
      const sizes = cards.map((card) => {
        const height = heights.get(card) ?? card.getBoundingClientRect().height;
        heights.set(card, height);
        return height;
      });
      const bottom = Array(columns).fill(0);
      cards.forEach((card, index) => {
        const y = Math.min(...bottom);
        const column = bottom.indexOf(y);
        const x = column * (width + gap);
        card.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
        bottom[column] += sizes[index] + gap;
      });
      grid.style.height = Math.max(0, Math.max(...bottom) - gap) + 'px';
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(arrange);
    }

    const resize = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target === grid && grid.clientWidth === gridWidth) continue;
        heights.delete(target);
        schedule();
      }
    });
    const update = new MutationObserver((changes) => {
      for (const { addedNodes, removedNodes } of changes) {
        for (const node of removedNodes) if (node instanceof Element) resize.unobserve(node);
        for (const node of addedNodes) if (node instanceof Element) resize.observe(node);
      }
      schedule();
    });

    arrange();
    resize.observe(grid);
    for (const card of grid.children) resize.observe(card);
    update.observe(grid, { childList: true });
    window.addEventListener('resize', schedule);
    return () => {
      resize.disconnect();
      update.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);

  return <div className={className} ref={container}>{children}</div>;
}
