import { Pulse } from "./common";
import { useApp } from "./state";

export function HomeScreen() {
  const { go, chain } = useApp();
  return (
    <div className="home">
      <section className="hero">
        <Pulse className="hero__pulse" />
        <h1 className="hero__title">
          Your contracts,
          <br />
          on time,
          <br />
          <em>without servers.</em>
        </h1>
        <p className="lede">
          Lock a budget in a job. Any bot may run it when it is due, and is paid only if your contract moves in the same
          transaction.
        </p>
        <div className="hero__actions">
          <button className="btn btn--big" onClick={() => go("payme")}>
            Pay me every 2 minutes
          </button>
          <button className="btn btn--ghost btn--big" onClick={() => go("network")}>
            See the network
          </button>
        </div>
        {chain && !chain.hb ? <p className="notice notice--info">Heartbeat is not deployed on this network yet.</p> : null}
      </section>

      <ol className="steps" aria-label="How it works">
        <li>
          <span className="steps__n">01</span>
          <h2>Lock a budget</h2>
          <p>A job names a contract instance, the action to run on it and when. It holds the fee for every run.</p>
        </li>
        <li>
          <span className="steps__n">02</span>
          <h2>Any bot runs it</h2>
          <p>When the job is due, any operator may run it. In turns mode, bonded operators take turns.</p>
        </li>
        <li>
          <span className="steps__n">03</span>
          <h2>No move, no pay</h2>
          <p>The job script pays the fee only if the target contract moves in the same transaction.</p>
        </li>
        <li>
          <span className="steps__n">04</span>
          <h2>Money goes where it should</h2>
          <p>A vesting release goes through a forwarder that only lets it reach the recipient.</p>
        </li>
      </ol>

      <section className="tiles" aria-label="Screens">
        <button className="tile" onClick={() => go("create")}>
          <strong>Create a job</strong>
          <span>Vesting releases, settings apply, DAO steps.</span>
        </button>
        <button className="tile" onClick={() => go("jobs")}>
          <strong>My jobs</strong>
          <span>What is due, what is left, top up or cancel.</span>
        </button>
        <button className="tile" onClick={() => go("cheat")}>
          <strong>Cheat test</strong>
          <span>Try to keep the money or run early. Watch the chain refuse.</span>
        </button>
      </section>
    </div>
  );
}
