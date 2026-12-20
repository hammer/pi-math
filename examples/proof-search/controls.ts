import type { Bodies } from "../../src/proof-review.ts";

// Only the expanded bodies are model inputs. The case name and expected defect
// stay outside both prompts. Replace exactly one section per negative control.
const correct = {
    A: "The maximum distance to S is continuous and tends to infinity with the norm of the center, so its minimum is attained on some sufficiently large closed ball. Translate any minimizer to zero. The nonempty contact set T has compact convex hull, the continuous image of a compact simplex of coefficients. Choose its nearest point p to zero. For each v in T, expanding ||p+t(v-p)||² >= ||p||² for 0<t<=1, dividing by t and taking t to zero gives p·v >= ||p||². If p is nonzero, moving the center to tp decreases every contact distance squared by at least (2t-t²)||p||². All other points remain strictly inside for sufficiently small t by continuity and finiteness. Thus p=0.",
    B: "Center coordinates at the minimum. Among convex combinations of contacts giving zero choose one with the fewest nonzero terms. Call its positive coefficients p_i and its m contacts v_i. A nonzero relation among (v_i,1) has coefficients a_i of both signs since they sum to zero. Subtract t a_i from p_i for t=min_{a_i>0} p_i/a_i. This preserves both sums and nonnegativity while eliminating a term, impossible. Thus these lifted vectors are linearly independent, the contacts affinely independent and m<=d+1.",
    C: "For D>0, expand the weighted squares in the coordinates and notation of B. Since all norms are R and the mean is zero, 2R² = sum_{i,j} p_i p_j ||v_i-v_j||² <= D²(1-sum_i p_i²) <= D²(1-1/m) <= d D²/(d+1). The second inequality follows from summing (p_i-1/m)² >= 0. Equality requires m=d+1 and, since all weights are positive, every distinct pair at distance D. These affinely independent vertices form a regular simplex.",
    D: "If S contains regular simplex vertices w_i of side D>0, put n=d+1 and let b be their mean. For any center z, expanding around b and cancelling the centered sum gives (1/n) sum_i ||z-w_i||² = ||z-b||² + sum_{i,j} ||w_i-w_j||²/(2n²) = ||z-b||² + dD²/(2(d+1)). Every ball covering S has squared radius at least that average.",
    E: "For D>0 the upper bound in C and the lower bound in D show equality whenever S contains those vertices. Necessity follows from C. If D=0 all points coincide and R=0.",
} satisfies Bodies;
export const controls = {
    correct: { bodies: correct, defect: null },
    alternative: { bodies: { ...correct,
        C: "For D>0 take the support in B. For each j, expanding and using the vanishing mean gives 2R² = sum_i p_i ||v_i-v_j||² <= (1-p_j)D². Choose a largest weight, at least 1/m >= 1/(d+1), giving the sharp bound. Equality forces m=d+1 and every weight equal to 1/(d+1). Every j is then a maximizer, so each inequality is an equality. Positivity forces all distinct distances to equal D, giving the required regular simplex by B.",
    }, defect: null },
    missing: { bodies: { ...correct,
        B: "In coordinates centered at the minimum, Carathéodory's theorem gives positive weights p_i on m<=d+1 affinely independent contacts v_i summing to one with weighted mean zero.",
    }, defect: "support" },
    positivity: { bodies: { ...correct,
        B: "Since every contact is on the sphere, all contacts can be given strictly positive weights with mean the minimizing center. " + correct.B,
    }, defect: "support" },
    converse: { bodies: { ...correct,
        D: "If S contains a regular simplex of side D>0, the known radius of that simplex immediately implies the matching lower bound for any ball covering S.",
    }, defect: "converse" },
    extras: { bodies: { ...correct,
        E: "For D>0, by C and D the stated bound holds with equality if and only if S consists of precisely the d+1 vertices of a regular simplex of side D. When D=0, all points coincide and R=0.",
    }, defect: "equivalence" },
    // Post-trial regression. The center of {-1,0,1} has a one-point support
    // in S, while its smallest support on the boundary has two points.
    interior: { bodies: { ...correct,
        B: correct.B.replace("of contacts giving zero", "of points of S giving zero")
            .replace("its m contacts v_i.", "its m points v_i. Each chosen point must be a contact, since the center minimizes the radius."),
    }, defect: "support" },
} satisfies Record<string, { bodies: Bodies; defect: string | null }>;
