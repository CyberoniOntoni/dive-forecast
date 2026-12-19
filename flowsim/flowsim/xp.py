"""Array backend: CuPy on an NVIDIA GPU when installed and working, NumPy on the CPU otherwise."""
import os
import numpy as np

xp = np
GPU = False
WHY_CPU = "FLOWSIM_CPU=1" if os.environ.get("FLOWSIM_CPU") == "1" else None
if WHY_CPU is None:
    try:
        import cupy
        cupy.zeros(1).sum()  # compiles a kernel: fails without a usable GPU, driver or NVRTC
        xp, GPU = cupy, True
    except ImportError:
        WHY_CPU = "CuPy is not installed"
    except Exception as e:
        WHY_CPU = f"CuPy could not use the GPU: {type(e).__name__}: {str(e).strip().splitlines()[0][:200] if str(e).strip() else ''}"


def to_host(a):
    return a.get() if GPU and hasattr(a, "get") else np.asarray(a)


def device_name():
    if not GPU:
        return f"CPU (NumPy; {WHY_CPU})" if WHY_CPU else "CPU (NumPy)"
    import cupy
    return cupy.cuda.runtime.getDeviceProperties(0)["name"].decode()
