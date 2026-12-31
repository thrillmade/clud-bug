import type { Metadata } from 'next';
import { Beetle, Wasp } from './specimens';

export const metadata: Metadata = { alternates: { canonical: '/' } };

// The briefs, the reviewers' findings, and the output are from 1 run of clud-bug 2.0.0. The repository
// was made up, and a stand-in for `gh` played GitHub. An ellipsis marks a cut.

export default function Home() {
  return (
    <main>
      <h1>clud-bug makes sure that work landing on a shared branch was reviewed by an agent that didn&rsquo;t build it.</h1>

      <section className="step first">
        <p className="why">
          An agent that writes a change and then reviews it tends to miss the same things twice. A rule to get a second
          review is easy to skip, and afterward nobody can tell whether it happened.
        </p>
        <div className="note">
          <h2>Review</h2>
          <p>
            This change tries a refund again when it times out. clud-bug writes a brief for each reviewer, and each one is
            a new agent.
          </p>
        </div>
        <div className="plate">
          <pre className="run">
            <kbd>clud-bug review HEAD</kbd>
          </pre>
          <div className="scene">
            <pre className="diff">
              <code>
                <span>{'  export function refund({ id, total }) {'}</span>
                <del>{'-   return post({ id, total });'}</del>
                <ins>
                  {'+   return '}
                  <b>{'retry(() =>'}</b>
                  {' post({ id, total })'}
                  <b>)</b>;
                </ins>
                <span>{'  }'}</span>
              </code>
            </pre>
            <div className="pair">
              <article>
                <Beetle className="insect" aria-hidden />
                <h3>Beetle</h3>
                <p>Reviews every change.</p>
                <samp className="brief">
                  Look for: anything that could break, whether the docs still match the code, and whether names, numbers,
                  and claims in changed text are true.
                </samp>
              </article>
              <article>
                <Wasp className="insect" aria-hidden />
                <h3>Wasp</h3>
                <p>Joins on risky work.</p>
                <samp className="brief">Look for: only this risk: money.</samp>
              </article>
            </div>
          </div>
        </div>
      </section>

      <section className="step">
        <div className="note">
          <h2>Refuse</h2>
          <p>1 blocking finding is enough to refuse a change. Here, each reviewer found the same problem.</p>
        </div>
        <div className="plate">
          <pre className="run">
            <kbd>clud-bug land retry-refunds</kbd>
            <samp>
              <span>
                clud-bug: <b>not landing pull request 12</b>:
              </span>
              <span className="finding">
                <Beetle className="mark" role="img" aria-label="Found by Beetle" />
                - blocking finding still open: src/refund.js:6 A refund that times out is resent without an idempotency
                key. The provider may already have acted, so <b>the customer can be refunded two or three times</b>. &hellip;
              </span>
              <span className="finding">
                <Wasp className="mark" role="img" aria-label="Found by Wasp" />
                - blocking finding still open: src/refund.js:6 A refund that times out is re-sent with no idempotency
                key, although the provider may already have acted, so{' '}
                <b>the customer can be refunded 2 or 3 times (e.g. 12600 for a 4200 order)</b>. &hellip;
              </span>
            </samp>
          </pre>
        </div>
      </section>

      <section className="step">
        <div className="note">
          <h2>Land</h2>
          <p>
            The fix adds a key, so a repeated request refunds the order only once. Beetle takes a second look, at the fix
            only.
          </p>
          <p>The output and the reviews are real. The repository on GitHub is made up.</p>
        </div>
        <div className="plate">
          <pre className="run">
            <kbd>clud-bug review HEAD --after cb-8ec682</kbd>
          </pre>
          <pre className="diff">
            <code>
              <del>{'-   return retry(() => post({ id, total }));'}</del>
              <ins>
                {'+   return retry(() => post({ id, total, '}
                <b>key: id</b>
                {' }));'}
              </ins>
            </code>
          </pre>
          <pre className="run">
            <kbd>clud-bug land retry-refunds</kbd>
            <samp>
              <span>
                <b>Merged pull request 12 into dev</b> as 17bc5d1&hellip;
              </span>
              <span>File these:</span>
              <span className="finding">
                <Beetle className="mark" role="img" aria-label="Found by Beetle" />
                - src/refund.js:6 If the provider saves failed results against a key, an order whose first refund request
                was rejected gets the same rejection on every later refund() call, &hellip;
              </span>
            </samp>
          </pre>
        </div>
      </section>

      <section className="step">
        <div className="note">
          <h2>Install</h2>
          <p>clud-bug runs on your machine, inside Claude Code. It never calls a model itself.</p>
          <p>
            <code>clud-bug lock</code> sets up its 2 hooks where your own settings can&rsquo;t turn them off.
          </p>
        </div>
        <div>
          <pre className="command">
            <kbd>npm install -g clud-bug</kbd>
          </pre>
          <pre className="command">
            <kbd>clud-bug lock</kbd>
          </pre>
          <h3>You need</h3>
          <ul>
            <li>Node 22.12 or later</li>
            <li>git</li>
            <li>the GitHub CLI, signed in</li>
            <li>
              Claude Code, with an agent named <code>reviewer</code>
            </li>
            <li>
              a repository on GitHub with a <code>dev</code> branch, or another branch that finished work lands on
            </li>
          </ul>
          <a className="next" href="https://github.com/thrillmade/clud-bug#a-first-run">
            Set it up in 5 steps
          </a>
        </div>
      </section>
    </main>
  );
}
