"""Array backend: CuPy on an NVIDIA GPU when installed and working, NumPy on the CPU otherwise."""
import os
import numpy as np

xp = np
GPU = False
if os.environ.get("FLOWSIM_CPU") != "1":
    try:
        import cupy
        cupy.zeros(1).sum()  # fails here when there is no usable GPU or driver
        xp, GPU = cupy, True
    except Exception:
        pass


def to_host(a):
    return a.get() if GPU and hasattr(a, "get") else np.asarray(a)


def device_name():
    if not GPU:
        return "CPU (NumPy)"
    import cupy
    return cupy.cuda.runtime.getDeviceProperties(0)["name"].decode()
