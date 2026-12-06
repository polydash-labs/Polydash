import { redactArgs, type ApprovalDecision } from "../lib/approvals";

export function ApprovalDialog(props: {
  decision: ApprovalDecision;
  name: string;
  args: unknown;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const pretty = JSON.stringify(redactArgs(props.args), null, 2);
  return (
    <div className="dialog-back" role="presentation">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="approval-title">
        <div className="kind">{props.decision.kind}</div>
        <h3 id="approval-title">Approve this {props.decision.kind}?</h3>
        <p>{props.decision.reason}</p>
        <p className="mono">{props.name}</p>
        <pre>{pretty}</pre>
        <div className="row">
          <button className="primary" type="button" onClick={props.onApprove}>
            Approve
          </button>
          <button className="ghost" type="button" onClick={props.onDeny} autoFocus>
            Deny
          </button>
        </div>
      </div>
    </div>
  );
}
