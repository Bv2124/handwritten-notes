// Digital Image Processing answer script, typed out from a sample PDF.
export const DIP_TEXT = `::center SECTION A

1. Define Digital Image.
	A digital image is a two-dimensional function f(x, y) in which x and y are spatial (plane) coordinates and the amplitude f at any pair (x, y) is a finite, discrete value called the intensity or gray level. It is represented as a matrix of M × N finite, discrete elements obtained by sampling and quantizing a continuous image.

2. What is Pixel?
	A pixel (picture element) is the smallest individual element of a digital image. Each pixel has a location (x, y) and a discrete intensity (or colour) value. An M × N image contains MN pixels.

3. Define Histogram.
	The histogram of a digital image with gray levels in the range [0, L-1] is the discrete function $h(r_k) = n_k$, where $r_k$ is the k-th gray level and $n_k$ is the number of pixels having that gray level. The normalized histogram is $p(r_k) = n_k / MN$.

4. What is Image Restoration?
	Image restoration is the process of recovering an original image from its degraded version by using prior knowledge of the degradation phenomenon (such as blur or noise) and applying the inverse process. It is an objective technique based on mathematical or probabilistic models of degradation.

5. List any two Noise models.
(i) Gaussian noise
(ii) Salt-and-pepper (impulse) noise
=> Others: Rayleigh, Erlang (Gamma), Exponential, Uniform.

---page
::center SECTION B

6.
## Explain fundamental steps in Digital Image Processing
	Digital image processing consists of the following fundamental steps. Each step may use the knowledge base, which holds information about the problem domain.

$Acquisition -> Enhancement -> Restoration -> Colour -> Wavelets -> Compression -> Morphology -> Segmentation -> Representation -> Recognition$

* **Image acquisition:** capturing the image with a sensor (camera, scanner) and digitizing it.
* **Image enhancement:** improving the image for a specific application (contrast, sharpening). It is subjective.
* **Image restoration:** recovering the original image by modelling the degradation. It is objective.
* **Colour image processing:** using colour models such as RGB, CMY and HSI.
* **Wavelets:** representing images at various degrees of resolution.
* **Compression:** reducing the storage or bandwidth needed for an image (JPEG, PNG).
* **Morphological processing:** extracting shape components using erosion, dilation, opening and closing.
* **Segmentation:** partitioning an image into its constituent regions or objects.
* **Representation and description:** converting segmented data into features.
* **Object recognition:** assigning a label to an object based on its descriptors.
* **Knowledge base:** stores prior knowledge and controls the interaction between modules.

8.
## Explain Gray Level Transformations - Negative, Log and Power-Law
	Gray level transformations are point operations of the form s = T(r), where r is the input pixel value and s is the output pixel value. The image has L gray levels (0 to L-1).

a) Image Negative
$s = L - 1 - r$
	Reverses the intensity levels. Useful for enhancing white or gray detail in dark regions, e.g. mammograms.

b) Log Transformation
$s = c log(1 + r)$
	Expands dark pixels and compresses bright ones, so it is used to display a Fourier spectrum.

c) Power-Law (Gamma) Transformation
$s = c r^{γ}$
* γ < 1: image becomes brighter.
* γ > 1: image becomes darker.
* γ = 1: identity transformation.
=> Used for **gamma correction** of display devices.

---page
9.
## Explain Smoothing and Sharpening spatial filters with 3x3 mask example
	Spatial filtering replaces each pixel by a function of its neighbourhood: g(x, y) = ΣΣ w(s, t) f(x+s, y+t).

## Smoothing (low-pass) filters
	Used for blurring and noise reduction. Box mask (× 1/9):

| 1 | 1 | 1 |
|---|---|---|
| 1 | 1 | 1 |
| 1 | 1 | 1 |

## Sharpening (high-pass) filters
	Based on the Laplacian, the second derivative. Composite mask:

| 0 | -1 | 0 |
|---|---|---|
| -1 | 5 | -1 |
| 0 | -1 | 0 |

## Numerical example
	Centre pixel 50 surrounded by pixels of value 10.
* Smoothing: (8 × 10 + 50) / 9 = 130 / 9 ≈ **14**.
* Laplacian: (10 + 10 + 10 + 10) - 4(50) = -160.
* Sharpening: 50 - (-160) = **210**.

---page
::center SECTION C

11. (a)
## Explain 4-adjacency, 8-adjacency and m-adjacency
* $N_4(p)$: the four horizontal and vertical neighbours.
* $N_D(p)$: the four diagonal neighbours.
* $N_8(p)$: all eight neighbours.

| Pair | 4-adjacent | 8-adjacent | m-adjacent |
|---|---|---|---|
| b, c | Yes | Yes | Yes |
| b, e | Yes | Yes | Yes |
| c, e | No | Yes | No |
| e, i | No | Yes | Yes |

=> m-adjacency removes the multiple-path ambiguity of 8-adjacency.

11. (b)
## Explain Histogram Equalization with example
$s_k = (L-1) Σ n_j / MN$

| $r_k$ | $n_k$ | CDF | $s_k$ |
|---|---|---|---|
| 0 | 790 | 0.19 | 1 |
| 1 | 1023 | 0.44 | 3 |
| 2 | 850 | 0.65 | 5 |
| 3 | 656 | 0.81 | 6 |
| 4 | 329 | 0.89 | 6 |
| 5 | 245 | 0.95 | 7 |
| 6 | 122 | 0.98 | 7 |
| 7 | 81 | 1.00 | 7 |

=> The histogram is spread over levels 1 to 7, so the contrast is improved.`;
