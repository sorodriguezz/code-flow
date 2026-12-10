function compose(middlewares) {
  return function run(ctx) {
    let last = -1;
    const dispatch = async (i) => {
      if (i <= last) throw new Error('next() called multiple times');
      last = i;
      const middleware = middlewares[i];
      if (!middleware) return;
      await middleware(ctx, () => dispatch(i + 1));
    };
    return dispatch(0);
  };
}

module.exports = { compose };
