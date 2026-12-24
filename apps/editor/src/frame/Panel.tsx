// SPDX-License-Identifier: GPL-3.0-or-later
/** A small LCARS frame within the page: a titled elbow over a narrow column of actions, with the content beside it. */
import type { ComponentChildren, JSX } from 'preact';

export function Panel({ title, colour, actions = [], children }: {
  title: string;
  colour: string;
  actions?: { label: string; onClick(): void }[];
  children: ComponentChildren;
}): JSX.Element {
  return (
    <section class="panel" style={{ '--colour': colour }}>
      <div class="panel-rail">
        <div class="panel-elbow" />
        {actions.map(a => <button key={a.label} type="button" onClick={a.onClick}>{a.label}</button>)}
        <div class="panel-fill" />
        <div class="panel-foot" />
      </div>
      <div class="panel-main">
        <header class="panel-head">
          <span class="fill" />
          <h3>{title}</h3>
          <span class="cap-right" />
        </header>
        <div class="panel-content">{children}</div>
        <div class="panel-base" />
      </div>
    </section>
  );
}
