// SPDX-License-Identifier: GPL-3.0-or-later
import { Frame } from '../lcars/Frame';
import { Prose } from '../Prose';
import text from '../content/privacy.md';
import { NAV } from './nav';

/** What the site keeps, where, and what a feedback report sends. */
export default function Privacy() {
  return (
    <Frame section="home" title="Privacy" code="01-0451" nav={NAV('privacy')}>
      <Prose html={text} />
    </Frame>
  );
}
