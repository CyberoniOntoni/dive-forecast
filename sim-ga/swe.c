/* Depth-averaged nonlinear shallow-water step, a C port of the October Malé sim's numba kernels (sim/swe.py on
 * branch claude/project-thread-rpqcy8): C-grid, forward-backward, upwind advection, implicit Manning friction,
 * wetting and drying, Flather + sponge on all four open edges. Arrays are row-major, row 0 = south.
 * Build: gcc -O3 -march=native -fopenmp -shared -fPIC swe.c -o swe.so */
#include <math.h>
#define G 9.81
#define H_DRY 0.05
#define IDX(i, j, w) ((long)(i) * (w) + (j))

static double flux_x(const double *eta, const double *u, const double *h, int ny, int nx, int i, int j) {
  double uu = u[IDX(i, j, nx + 1)];
  if (uu == 0.0) return 0.0;
  int c = uu > 0 ? (j - 1 < 0 ? 0 : j - 1) : (j > nx - 1 ? nx - 1 : j);
  if (h[IDX(i, c, nx)] < 0) return 0.0;
  double H = h[IDX(i, c, nx)] + eta[IDX(i, c, nx)];
  return uu * (H > 0 ? H : 0);
}
static double flux_y(const double *eta, const double *v, const double *h, int ny, int nx, int i, int j) {
  double vv = v[IDX(i, j, nx)];
  if (vv == 0.0) return 0.0;
  int c = vv > 0 ? (i - 1 < 0 ? 0 : i - 1) : (i > ny - 1 ? ny - 1 : i);
  if (h[IDX(c, j, nx)] < 0) return 0.0;
  double H = h[IDX(c, j, nx)] + eta[IDX(c, j, nx)];
  return vv * (H > 0 ? H : 0);
}

static void momentum(int ny, int nx, const double *eta, const double *u, const double *v, const double *h, const double *n2,
                     double *un, double *vn, double dt, double dx, double f, double nu,
                     const double *ew, const double *ee, const double *es, const double *en) {
  #pragma omp parallel for schedule(static)
  for (int i = 0; i < ny; i++) {
    for (int j = 0; j <= nx; j++) {
      long k = IDX(i, j, nx + 1);
      if (j == 0 || j == nx) {
        int cj = j == 0 ? 0 : nx - 1;
        double hc = h[IDX(i, cj, nx)];
        if (hc < 0) { un[k] = 0; continue; }
        double H = fmax(hc + eta[IDX(i, cj, nx)], H_DRY);
        double sgn = j == 0 ? -1.0 : 1.0, ext = j == 0 ? ew[i] : ee[i];
        un[k] = sgn * sqrt(G / H) * (eta[IDX(i, cj, nx)] - ext);
        continue;
      }
      double hl = h[IDX(i, j - 1, nx)], hr = h[IDX(i, j, nx)];
      if (hl < 0 || hr < 0) { un[k] = 0; continue; }
      double Hl = hl + eta[IDX(i, j - 1, nx)], Hr = hr + eta[IDX(i, j, nx)];
      double grad = (eta[IDX(i, j, nx)] - eta[IDX(i, j - 1, nx)]) / dx;
      if ((Hl < H_DRY && Hr < H_DRY) || (grad > 0 && Hr < H_DRY) || (grad < 0 && Hl < H_DRY)) { un[k] = 0; continue; }
      double uu = u[k];
      double vb = 0.25 * (v[IDX(i, j - 1, nx)] + v[IDX(i, j, nx)] + v[IDX(i + 1, j - 1, nx)] + v[IDX(i + 1, j, nx)]);
      double ax = uu > 0 ? uu * (uu - u[k - 1]) / dx : uu * (u[k + 1] - uu) / dx;
      int iS = i > 0 ? i - 1 : 0, iN = i < ny - 1 ? i + 1 : ny - 1;
      double ay = vb > 0 ? vb * (uu - u[IDX(iS, j, nx + 1)]) / dx : vb * (u[IDX(iN, j, nx + 1)] - uu) / dx;
      double lap = (u[k - 1] + u[k + 1] + u[IDX(iS, j, nx + 1)] + u[IDX(iN, j, nx + 1)] - 4 * uu) / (dx * dx);
      double Hf = fmax(0.5 * (Hl + Hr), H_DRY);
      double us = uu + dt * (-G * grad - ax - ay + f * vb + nu * lap);
      double sp = sqrt(uu * uu + vb * vb);
      double nf = 0.5 * (n2[IDX(i, j - 1, nx)] + n2[IDX(i, j, nx)]);
      un[k] = us / (1.0 + dt * G * nf * sp / pow(Hf, 4.0 / 3.0));
    }
  }
  #pragma omp parallel for schedule(static)
  for (int i = 0; i <= ny; i++) {
    for (int j = 0; j < nx; j++) {
      long k = IDX(i, j, nx);
      if (i == 0 || i == ny) {
        int ci = i == 0 ? 0 : ny - 1;
        double hc = h[IDX(ci, j, nx)];
        if (hc < 0) { vn[k] = 0; continue; }
        double H = fmax(hc + eta[IDX(ci, j, nx)], H_DRY);
        double sgn = i == 0 ? -1.0 : 1.0, ext = i == 0 ? es[j] : en[j];
        vn[k] = sgn * sqrt(G / H) * (eta[IDX(ci, j, nx)] - ext);
        continue;
      }
      double hs = h[IDX(i - 1, j, nx)], hn = h[IDX(i, j, nx)];
      if (hs < 0 || hn < 0) { vn[k] = 0; continue; }
      double Hs = hs + eta[IDX(i - 1, j, nx)], Hn = hn + eta[IDX(i, j, nx)];
      double grad = (eta[IDX(i, j, nx)] - eta[IDX(i - 1, j, nx)]) / dx;
      if ((Hs < H_DRY && Hn < H_DRY) || (grad > 0 && Hn < H_DRY) || (grad < 0 && Hs < H_DRY)) { vn[k] = 0; continue; }
      double vv = v[k];
      double ub = 0.25 * (u[IDX(i - 1, j, nx + 1)] + u[IDX(i - 1, j + 1, nx + 1)] + u[IDX(i, j, nx + 1)] + u[IDX(i, j + 1, nx + 1)]);
      double ay = vv > 0 ? vv * (vv - v[IDX(i - 1, j, nx)]) / dx : vv * (v[IDX(i + 1, j, nx)] - vv) / dx;
      int jW = j > 0 ? j - 1 : 0, jE = j < nx - 1 ? j + 1 : nx - 1;
      double ax = ub > 0 ? ub * (vv - v[IDX(i, jW, nx)]) / dx : ub * (v[IDX(i, jE, nx)] - vv) / dx;
      double lap = (v[IDX(i - 1, j, nx)] + v[IDX(i + 1, j, nx)] + v[IDX(i, jW, nx)] + v[IDX(i, jE, nx)] - 4 * vv) / (dx * dx);
      double Hf = fmax(0.5 * (Hs + Hn), H_DRY);
      double vs = vv + dt * (-G * grad - ax - ay - f * ub + nu * lap);
      double sp = sqrt(vv * vv + ub * ub);
      double nf = 0.5 * (n2[IDX(i - 1, j, nx)] + n2[IDX(i, j, nx)]);
      vn[k] = vs / (1.0 + dt * G * nf * sp / pow(Hf, 4.0 / 3.0));
    }
  }
}

static void continuity(int ny, int nx, double *eta, const double *u, const double *v, const double *h, const double *sponge,
                       const int *edge, double dt, double dx, double relax,
                       const double *ew, const double *ee, const double *es, const double *en) {
  #pragma omp parallel for schedule(static)
  for (int i = 0; i < ny; i++)
    for (int j = 0; j < nx; j++) {
      long c = IDX(i, j, nx);
      if (h[c] < 0) continue;
      double fl = flux_x(eta, u, h, ny, nx, i, j), fr = flux_x(eta, u, h, ny, nx, i, j + 1);
      double fs = flux_y(eta, v, h, ny, nx, i, j), fn = flux_y(eta, v, h, ny, nx, i + 1, j);
      double e = eta[c] - dt / dx * (fr - fl + fn - fs);
      eta[c] = e < -h[c] ? -h[c] : e;
    }
  /* fluxes read neighbours' eta: the update above is in place, as in the numba original (prange rows). */
  #pragma omp parallel for schedule(static)
  for (int i = 0; i < ny; i++)
    for (int j = 0; j < nx; j++) {
      long c = IDX(i, j, nx);
      double w = sponge[c] * relax;
      if (w > 0) {
        int k = edge[c];
        double t = k == 0 ? ew[i] : k == 1 ? ee[i] : k == 2 ? es[j] : en[j];
        eta[c] += w * (t - eta[c]);
      }
    }
}

/* Run nsteps; edge levels interpolated linearly in a table every tab_dt seconds. u/v and un/vn are swapped by
 * copying back so the caller's buffers keep their meaning. Returns the new time. */
double run_steps(int ny, int nx, double *eta, double *u, double *v, const double *h, const double *n2, const double *sponge,
                 const int *edge, double *un, double *vn, double t, int nsteps, double dt, double dx, double f, double nu,
                 double relax, double tab_dt, int ntab, const double *tw, const double *te, const double *ts, const double *tn,
                 double *ew, double *ee, double *es, double *en) {
  for (int s = 0; s < nsteps; s++) {
    double kf = t / tab_dt;
    int k0 = (int)kf; if (k0 < 0) k0 = 0; if (k0 > ntab - 2) k0 = ntab - 2;
    double a = kf - k0; if (a < 0) a = 0; if (a > 1) a = 1;
    for (int i = 0; i < ny; i++) { ew[i] = tw[IDX(k0, i, ny)] * (1 - a) + tw[IDX(k0 + 1, i, ny)] * a;
                                   ee[i] = te[IDX(k0, i, ny)] * (1 - a) + te[IDX(k0 + 1, i, ny)] * a; }
    for (int j = 0; j < nx; j++) { es[j] = ts[IDX(k0, j, nx)] * (1 - a) + ts[IDX(k0 + 1, j, nx)] * a;
                                   en[j] = tn[IDX(k0, j, nx)] * (1 - a) + tn[IDX(k0 + 1, j, nx)] * a; }
    momentum(ny, nx, eta, u, v, h, n2, un, vn, dt, dx, f, nu, ew, ee, es, en);
    long nu_ = (long)ny * (nx + 1), nv_ = (long)(ny + 1) * nx;
    #pragma omp parallel for
    for (long q = 0; q < nu_; q++) u[q] = un[q];
    #pragma omp parallel for
    for (long q = 0; q < nv_; q++) v[q] = vn[q];
    continuity(ny, nx, eta, u, v, h, sponge, edge, dt, dx, relax, ew, ee, es, en);
    t += dt;
  }
  return t;
}
