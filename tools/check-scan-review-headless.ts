import { print } from "ziran";
import { scanReviewChecks } from "./scan-review-checks";

scanReviewChecks((ok, label) => {
  if (!ok) throw new Error(label);
  print("PASS scan review: " + label);
});
print("SCAN_REVIEW_COMPLETE");
