import { approvalSummary, redactArgs, type ApprovalDecision, type ApprovalWalletContext } from "../lib/approvals";

export function ApprovalDialog(props: {
  decision: ApprovalDecision;
  name: string;
  args: unknown;
  /** Live wallet read, when one exists — drives the cap lines in the summary. */
  wallet?: ApprovalWalletContext;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const summary = approvalSummary(props.name, props.args, props.decision, props.wallet);
  const pretty = JSON.stringify(redactArgs(props.args), null, 2);
  return (
    <div className="dialog-back" role="presentation">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="approval-title">
        <h3 id="approval-title">{summary.title}</h3>
        <dl className="summary">
          {summary.lines.map((line) => (
            <div className="summary-row" key={line.label}>
              <dt>{line.label}</dt>
              <dd>{line.value}</dd>
            </div>
          ))}
          <div className="summary-row">
            <dt>Tool</dt>
            <dd>{summary.tool}</dd>
          </div>
        </dl>
        <p className="fine">Nothing runs until you approve it.</p>
        <div className="row">
          <button className="primary" type="button" onClick={props.onApprove}>
            Approve
          </button>
          <button className="ghost" type="button" onClick={props.onDeny} autoFocus>
            Deny
          </button>
        </div>
        <details className="details">
          <summary>Details</summary>
          <pre>{pretty}</pre>
        </details>
      </div>
    </div>
  );
}
