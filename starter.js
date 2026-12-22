/* Starter cards: eight for each subject. Plain LaTeX and HTML, all tagged 'starter'. */
(function (root) {
  'use strict';
  const R = String.raw;
  const set = (subject, rows) => ({ subject, cards: rows.map(([type, tag, front, back]) => ({ type, front, back, tags: ['starter', tag] })) });
  const STARTER = [
    set('Specialised', [
      ['basic', 'complex-numbers', R`State De Moivre's theorem for \((\cos\theta + i\sin\theta)^n\), where \(n\) is an integer.`, R`\[(\cos\theta + i\sin\theta)^n = \cos n\theta + i\sin n\theta\]`],
      ['typed', 'complex-numbers', R`What is the modulus \(|3 + 4i|\)?`, R`5`],
      ['cloze', 'complex-numbers', R`To multiply two complex numbers in polar form, {{c1::multiply}} the moduli and {{c2::add}} the arguments.`, R`\[r_1\operatorname{cis}\theta_1 \times r_2\operatorname{cis}\theta_2 = r_1 r_2\operatorname{cis}(\theta_1 + \theta_2)\]`],
      ['basic', 'calculus', R`What is \(\dfrac{d}{dx}\arctan x\)?`, R`\[\frac{1}{1 + x^2}\]`],
      ['cloze', 'calculus', R`Integration by parts: \(\displaystyle\int u\,\frac{dv}{dx}\,dx = {{c1::uv - \int v\,\frac{du}{dx}\,dx}}\)`, R`It comes from the product rule for differentiation.`],
      ['basic', 'calculus', R`The region under \(y = f(x)\) from \(x = a\) to \(x = b\) is rotated once about the \(x\)-axis. What is the volume?`, R`\[V = \pi\int_a^b \bigl[f(x)\bigr]^2\,dx\]`],
      ['basic', 'matrices', R`When does \(A = \begin{pmatrix} a & b \\ c & d \end{pmatrix}\) have an inverse, and what is it?`, R`When \(ad - bc \neq 0\):\[A^{-1} = \frac{1}{ad - bc}\begin{pmatrix} d & -b \\ -c & a \end{pmatrix}\]`],
      ['basic', 'series', R`An infinite geometric series has first term \(a \neq 0\) and common ratio \(r\). When does it converge, and to what?`, R`When \(|r| &lt; 1\), and then \(S_\infty = \dfrac{a}{1 - r}\).`],
    ]),
    set('Chemistry', [
      ['cloze', 'redox', R`Oxidation is the {{c1::loss}} of electrons. Reduction is the {{c2::gain}} of electrons.`, R`Remember it as OIL RIG.`],
      ['basic', 'acids-and-bases', R`How is pH calculated from the hydrogen ion concentration?`, R`\[\text{pH} = -\log_{10}[\ce{H+}]\]with \([\ce{H+}]\) in mol/L.`],
      ['cloze', 'combustion', R`Complete combustion of methane: \(\ce{CH4 + 2O2 -> {{c1::CO2 + 2H2O}}}\)`, R`Complete combustion needs plenty of oxygen.`],
      ['basic', 'equilibrium', R`\(\ce{N2(g) + 3H2(g) <=> 2NH3(g)}\)<br>The volume of the container is reduced at constant temperature. Which way does the equilibrium shift, and why?`, R`To the right, towards \(\ce{NH3}\). The pressure rises, and the shift partly opposes this by moving to the side with fewer gas molecules (2 instead of 4).`],
      ['basic', 'equilibrium', R`Which one of these changes the value of \(K_c\) for a reaction: concentration, pressure, a catalyst or temperature?`, R`Only temperature.`],
      ['reversed', 'organic', R`Functional group \(\ce{-COOH}\)`, R`Carboxyl group (carboxylic acids)`],
      ['typed', 'atomic-structure', R`Which element has the ground state electron configuration \(1s^2\,2s^2\,2p^6\,3s^1\)?`, R`Sodium`],
      ['basic', 'amount-of-substance', R`How do you find the amount in moles from a mass, and from a solution?`, R`From a mass: \(n = \dfrac{m}{M}\)<br>From a solution: \(n = cV\), with \(V\) in litres.`],
    ]),
    set('HAP maths', [
      ['basic', 'calculus', R`Let \(f\) be continuous on \([a, b]\) and \(F(x) = \displaystyle\int_a^x f(t)\,dt\). What is \(F'(x)\) for \(a &lt; x &lt; b\)?`, R`\(F'(x) = f(x)\). This is the first part of the fundamental theorem of calculus.`],
      ['cloze', 'calculus', R`The Maclaurin series of \(e^x\) is \(\displaystyle\sum_{n=0}^{\infty} {{c1::\frac{x^n}{n!}}}\), and it converges for {{c2::every real \(x\)}}.`, R``],
      ['basic', 'calculus', R`State the mean value theorem.`, R`If \(f\) is continuous on \([a, b]\) and differentiable on \((a, b)\), then there is some \(c\) in \((a, b)\) with\[f'(c) = \frac{f(b) - f(a)}{b - a}.\]`],
      ['basic', 'series', R`Let \(L = \displaystyle\lim_{n\to\infty}\left|\frac{a_{n+1}}{a_n}\right|\). What does the ratio test say about \(\sum a_n\)?`, R`\(L &lt; 1\): it converges absolutely.<br>\(L &gt; 1\): it diverges.<br>\(L = 1\): the test tells you nothing.`],
      ['basic', 'linear-algebra', R`What does it mean for \(\lambda\) to be an eigenvalue of a square matrix \(A\)?`, R`There is a non-zero vector \(\mathbf{v}\) with \(A\mathbf{v} = \lambda\mathbf{v}\).<br>Equivalently, \(\det(A - \lambda I) = 0\).`],
      ['cloze', 'linear-algebra', R`Rank-nullity theorem: for an \(m \times n\) matrix \(A\), \(\operatorname{rank}(A) + \operatorname{nullity}(A) = {{c1::n}}\).`, R`\(n\) is the number of columns.`],
      ['basic', 'linear-algebra', R`When are the vectors \(\mathbf{v}_1, \dots, \mathbf{v}_k\) linearly independent?`, R`When the only solution of \(c_1\mathbf{v}_1 + \dots + c_k\mathbf{v}_k = \mathbf{0}\) is \(c_1 = \dots = c_k = 0\).`],
      ['basic', 'linear-algebra', R`\(A\) and \(B\) are \(n \times n\) matrices. What are \(\det(AB)\) and \(\det(A^T)\)?`, R`\(\det(AB) = \det(A)\det(B)\)<br>\(\det(A^T) = \det(A)\)`],
    ]),
    set('Economics', [
      ['basic', 'scarcity', R`What is opportunity cost?`, R`The value of the next best alternative given up when a choice is made.`],
      ['basic', 'elasticity', R`The price of a sandwich rises from $4 to $5 and the quantity demanded falls from 100 to 80 a day. Using simple percentage changes, what is the price elasticity of demand?`, R`Quantity changes by \(-20\%\) and price by \(+25\%\), so\[\text{PED} = \frac{-20\%}{+25\%} = -0.8\]Demand is price inelastic, because the size of the number is less than 1.`],
      ['cloze', 'macroeconomics', R`Aggregate expenditure: \(Y = C + I + G + {{c1::(X - M)::trade}}\)`, R`Consumption, investment, government spending and net exports.`],
      ['cloze', 'supply-and-demand', R`A change in the good's own price causes a {{c1::movement along}} its demand curve. A change in another factor, such as income, causes a {{c2::shift of}} the demand curve.`, R``],
      ['basic', 'macroeconomics', R`What is the difference between fiscal policy and monetary policy in Australia?`, R`Fiscal policy is the government's use of spending and taxation.<br>Monetary policy is run by the Reserve Bank of Australia, mainly by setting the cash rate target.`],
      ['basic', 'labour-market', R`How is the unemployment rate calculated?`, R`\[\frac{\text{number unemployed}}{\text{labour force}} \times 100\%\]The labour force is the employed plus the unemployed.`],
      ['reversed', 'trade', R`Comparative advantage`, R`Being able to produce a good at a lower opportunity cost than another producer`],
      ['basic', 'market-failure', R`What is a negative externality? Give an example.`, R`A cost of producing or consuming something that falls on a third party who is not part of the transaction. Example: air pollution from a factory.`],
    ]),
    set('UCAT', [
      ['cloze', 'overview', R`The four UCAT subtests are {{c1::Verbal Reasoning}}, {{c2::Decision Making}}, {{c3::Quantitative Reasoning}} and {{c4::Situational Judgement}}.`, R`Abstract Reasoning was removed from 2025.`],
      ['basic', 'strategy', R`You are running out of time on a UCAT question. Leave it blank or guess?`, R`Guess, flag it and move on. There is no penalty for a wrong answer.`],
      ['basic', 'verbal-reasoning', R`In a true, false or can't tell question, when is the answer "can't tell"?`, R`When the passage alone does not give enough information to show that the statement is true or that it is false. Do not use outside knowledge.`],
      ['basic', 'decision-making', R`In a logic question, "some doctors are runners" is true. Does it follow that some doctors are not runners?`, R`No. "Some" means at least one, and it could be all of them.`],
      ['typed', 'quick-maths', R`What is \(\tfrac{1}{8}\) as a percentage?`, R`12.5%`],
      ['basic', 'quick-maths', R`A price after a 20% discount is $60. What was the original price?`, R`$75, because \(60 \div 0.8 = 75\).<br>Do not add 20% to $60: the 20% was taken from the original price.`],
      ['basic', 'quick-maths', R`How do you change km/h to m/s?`, R`Divide by 3.6. For example, 90 km/h is 25 m/s.`],
      ['basic', 'situational-judgement', R`In an appropriateness question, does a response have to solve the whole problem to be appropriate?`, R`No. Judge whether it is a suitable thing to do in the situation, not whether it is the only thing that should be done.`],
    ]),
  ];
  root.STARTER = STARTER;
  if (typeof module !== 'undefined' && module.exports) module.exports = STARTER;
})(typeof globalThis !== 'undefined' ? globalThis : this);
